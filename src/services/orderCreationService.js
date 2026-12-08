// src/services/orderCreationService.js
// SERVICE METIER - Logique de création de commande e-commerce
// STANDARD: Industriel / Bank Grade

const mongoose = require('mongoose');
const Order = require('../models/Order');
const Product = require('../models/Product');
const User = require('../models/User');
const { sendNotification } = require('./notificationService');
const { sendEmail } = require('../utils/emailService');
const AppError = require('../utils/AppError');
const { calculateDeliveryPrice } = require('../utils/geoUtils');
const { isSellerMarketplaceEligible } = require('../utils/productHelpers');
const { computeShopOpenState } = require('../utils/shopStatusHelper');
const { generateDistinctOrderCodes, sanitizeOrderForUser } = require('../utils/orderCodeHelper');
const logger = require('../config/logger');

const createOrder = async (customerId, customerName, orderData, io) => {
  const { items, sellerId, shippingAddress, paymentMethod = 'Cash' } = orderData;

  if (!items || items.length === 0) throw new AppError('Le panier est vide', 400);

  const seller = await User.findById(sellerId);
  if (!isSellerMarketplaceEligible(seller)) {
    throw new AppError("Cette boutique n'est plus disponible pour recevoir des commandes.", 404);
  }

  const mainShopState = computeShopOpenState(seller);
  if (!mainShopState.isShopOpen) {
    throw new AppError(
      `Cette boutique est fermée pour le moment${mainShopState.nextOpeningLabel ? ` (${mainShopState.nextOpeningLabel})` : ''}. Vous pourrez commander à sa réouverture.`,
      400
    );
  }

  if (!seller.currentLocation || 
      !seller.currentLocation.coordinates || 
      (seller.currentLocation.coordinates[0] === 0 && seller.currentLocation.coordinates[1] === 0)) {
    throw new AppError("La boutique de ce vendeur n'est pas encore localisée sur la carte. Les commandes ne sont pas disponibles pour le moment.", 400);
  }

  let itemsPrice = 0;
  const validatedItems = [];

  for (const item of items) {
    const product = await Product.findById(item.product || item.id).populate('seller', 'role isBanned isDeleted shopStatus');
    if (!product || !product.isActive || product.isSoldOut || !isSellerMarketplaceEligible(product.seller)) {
      throw new AppError(`Produit ${item.name || 'indéfini'} indisponible ou boutique suspendue`, 400);
    }
    if (!computeShopOpenState(product.seller).isShopOpen) {
      throw new AppError(`La boutique proposant « ${product.name} » est actuellement fermée.`, 400);
    }
    
    if (product.manageStock && product.stockCount < item.quantity) {
      throw new AppError(`Stock insuffisant pour ${product.name} (Disponible : ${product.stockCount})`, 400);
    }
    
    itemsPrice += product.price * item.quantity;
    validatedItems.push({
      product: product._id,
      name: product.name,
      quantity: item.quantity,
      price: product.price
    });
  }

  const uniqueSellers = new Set(items.map(item => (item.sellerId || sellerId).toString()));
  const nbSellers = uniqueSellers.size;
  const deliveryPrice = calculateDeliveryPrice();

  const totalPrice = itemsPrice + deliveryPrice;
  logger.info(`[ORDER] Calc: Vendeurs=${nbSellers}, Livraison=${deliveryPrice}F, Total=${totalPrice}F`);

  const codes = generateDistinctOrderCodes();

  const order = await Order.create({
    customer: customerId,
    seller: sellerId,
    items: validatedItems,
    itemsPrice,
    deliveryPrice,
    totalPrice,
    shippingAddress,
    paymentMethod,
    status: 'pending',
    pickupCode: codes.pickupCode,
    deliveryCode: codes.deliveryCode,
    settlementCode: codes.settlementCode,
    codesGeneratedAt: new Date(),
    settlementStatus: 'none',
    history: [{ status: 'pending', comment: 'Commande effectuée' }]
  });

  for (const item of validatedItems) {
    try {
      await Product.findByIdAndUpdate(item.product, { $inc: { salesCount: item.quantity } });
    } catch (err) {
      logger.error(`[ORDER POPULARITY] Échec incrémentation salesCount pour ${item.product}: ${err.message}`);
    }
  }

  const populatedOrder = await Order.findById(order._id).populate('customer seller');

  if (io) {
    io.to(sellerId.toString()).emit('new_order', sanitizeOrderForUser(populatedOrder, 'seller'));
  }

  try {
    await sendNotification(
      sellerId,
      'Nouvelle commande !',
      `Vous avez reçu une commande de ${(itemsPrice).toLocaleString()} F.`,
      'NEW_ORDER',
      { orderId: order._id.toString() }
    );

    await sendEmail({
      email: seller.email,
      subject: `[YELY] Nouvelle commande #${order._id.toString().slice(-6)}`,
      message: `Vous avez reçu une nouvelle commande de ${customerName}. Connectez-vous sur votre dashboard vendeur pour la valider.`
    });
  } catch (sideEffectError) {
    logger.error(`[ORDER SIDE-EFFECTS] Erreur non bloquante: ${sideEffectError.message}`);
  }

  return sanitizeOrderForUser(populatedOrder, 'customer');
};

module.exports = {
  createOrder
};
