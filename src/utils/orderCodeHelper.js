// src/utils/orderCodeHelper.js
// UTILITAIRE CODES DE CONFIANCE - Generation et filtrage strict par role
// STANDARD: Industriel / Bank Grade

const crypto = require('crypto');

const generateFourDigitCode = () => {
  return crypto.randomInt(1000, 10000).toString();
};

const generateDistinctOrderCodes = () => {
  const pickupCode = generateFourDigitCode();

  let deliveryCode = generateFourDigitCode();
  while (deliveryCode === pickupCode) {
    deliveryCode = generateFourDigitCode();
  }

  let settlementCode = generateFourDigitCode();
  while (settlementCode === pickupCode || settlementCode === deliveryCode) {
    settlementCode = generateFourDigitCode();
  }

  return { pickupCode, deliveryCode, settlementCode };
};

const ensureOrderCodes = (order) => {
  if (!order) return false;
  let changed = false;

  if (!order.pickupCode) {
    order.pickupCode = generateFourDigitCode();
    changed = true;
  }

  if (!order.deliveryCode) {
    let code = generateFourDigitCode();
    while (code === order.pickupCode) {
      code = generateFourDigitCode();
    }
    order.deliveryCode = code;
    changed = true;
  }

  if (!order.settlementCode) {
    let code = generateFourDigitCode();
    while (code === order.pickupCode || code === order.deliveryCode) {
      code = generateFourDigitCode();
    }
    order.settlementCode = code;
    changed = true;
  }

  return changed;
};

const resolveOrderViewerRole = (order, user) => {
  if (!user) return 'driver';
  const role = user.role;
  if (role === 'admin' || role === 'superadmin') return 'admin';

  const userId = (user._id || user.id || '').toString();
  const sellerId = (order?.seller?._id || order?.seller || '').toString();
  const customerId = (order?.customer?._id || order?.customer || '').toString();

  if (sellerId && userId === sellerId) return 'seller';
  if (customerId && userId === customerId) return 'customer';
  return 'driver';
};

const sanitizeOrderForUser = (orderDoc, viewerRole = 'driver') => {
  if (!orderDoc) return null;
  const obj = typeof orderDoc.toObject === 'function' ? orderDoc.toObject() : { ...orderDoc };

  if (viewerRole === 'admin' || viewerRole === 'superadmin') {
    return obj;
  }

  if (viewerRole === 'seller') {
    delete obj.deliveryCode;
    return obj;
  }

  if (viewerRole === 'customer') {
    delete obj.pickupCode;
    delete obj.settlementCode;
    return obj;
  }

  // Livreur ou autre tiers : aucun code secret expose
  delete obj.pickupCode;
  delete obj.deliveryCode;
  delete obj.settlementCode;
  return obj;
};

const sanitizeLedgerForUser = (ledgerDoc, viewerRole = 'driver') => {
  if (!ledgerDoc) return null;
  const obj = typeof ledgerDoc.toObject === 'function' ? ledgerDoc.toObject() : { ...ledgerDoc };

  if (viewerRole === 'seller' || viewerRole === 'admin' || viewerRole === 'superadmin') {
    return obj;
  }

  delete obj.settlementCode;
  return obj;
};

const buildSafeOrderSummary = (order) => {
  if (!order) return null;
  return {
    _id: order._id,
    orderShortId: order._id ? order._id.toString().slice(-6).toUpperCase() : '',
    status: order.status,
    itemsPrice: order.itemsPrice || 0,
    deliveryPrice: order.deliveryPrice || 0,
    totalPrice: order.totalPrice || 0,
    cashCollectedByDriver: !!order.cashCollectedByDriver,
    settlementStatus: order.settlementStatus || 'none'
  };
};

module.exports = {
  generateFourDigitCode,
  generateDistinctOrderCodes,
  ensureOrderCodes,
  resolveOrderViewerRole,
  sanitizeOrderForUser,
  sanitizeLedgerForUser,
  buildSafeOrderSummary
};
