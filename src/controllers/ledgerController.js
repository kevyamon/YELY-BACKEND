// src/controllers/ledgerController.js
// CONTROLLER LEDGER - Réconciliation Financière & Sécurité Cash par Code
// STANDARD: Audit Grade (Traçabilité des Flux)

const Ledger = require('../models/Ledger');
const Order = require('../models/Order');
const User = require('../models/User');
const notificationService = require('../services/notificationService');
const AppError = require('../utils/AppError');
const logger = require('../config/logger');
const { sanitizeLedgerForUser, sanitizeOrderForUser } = require('../utils/orderCodeHelper');

/**
 * @desc    Récupérer l'ardoise (dettes actives ou historique) de l'utilisateur connecté
 * @route   GET /api/v1/ledger
 * @access  Private (Driver/Seller/Admin)
 */
exports.getMyLedger = async (req, res, next) => {
  try {
    const requestedStatus = req.query.status || 'pending';
    const query = {};
    if (requestedStatus !== 'all') {
      query.status = requestedStatus;
    }

    const isDriverLike = ['driver', 'courier'].includes(req.user.role);
    if (isDriverLike) {
      query.driver = req.user._id;
    } else if (req.user.role === 'seller') {
      query.seller = req.user._id;
    } else if (req.user.role !== 'admin' && req.user.role !== 'superadmin') {
      return next(new AppError('Non autorisé', 403));
    }

    const entries = await Ledger.find(query)
      .populate('driver', 'name phone')
      .populate('seller', 'name phone address')
      .populate('order', 'totalPrice itemsPrice deliveryPrice createdAt settlementStatus')
      .sort('-createdAt')
      .lean();

    const sanitizedEntries = entries.map((entry) => sanitizeLedgerForUser(entry, req.user.role));

    const responsePayload = {
      success: true,
      count: sanitizedEntries.length,
      data: sanitizedEntries
    };

    if (isDriverLike) {
      const driverUser = await User.findById(req.user._id).select('ledger').lean();
      responsePayload.driverLedger = {
        currentCashDebt: driverUser?.ledger?.currentCashDebt || 0,
        maxCashDebt: driverUser?.ledger?.maxCashDebt || 50000,
        isBlocked: !!driverUser?.ledger?.isBlocked
      };
    }

    res.status(200).json(responsePayload);
  } catch (error) {
    next(error);
  }
};

/**
 * @desc    Régulariser une dette par le livreur grâce au code de reversement donné par le vendeur
 * @route   PATCH /api/v1/ledger/:id/settle
 * @access  Private (Driver/Admin)
 */
exports.settleLedgerWithCode = async (req, res, next) => {
  try {
    const { settlementCode } = req.body;
    const submittedCode = String(settlementCode || '').trim();

    if (!/^\d{4}$/.test(submittedCode)) {
      return next(new AppError('Veuillez saisir le code de confirmation à 4 chiffres donné par le vendeur.', 400));
    }

    const ledger = await Ledger.findById(req.params.id)
      .populate('driver', 'name phone email ledger')
      .populate('seller', 'name phone')
      .populate('order');

    if (!ledger) {
      return next(new AppError('Dette introuvable.', 404));
    }

    if (
      ['driver', 'courier'].includes(req.user.role) &&
      ledger.driver?._id?.toString() !== req.user._id.toString()
    ) {
      return next(new AppError("Vous n'êtes pas autorisé à régler cette dette.", 403));
    }

    if (ledger.status === 'cleared') {
      return next(new AppError('Ce reversement a déjà été validé et soldé.', 400));
    }

    const expectedCode = String(
      ledger.settlementCode || ledger.order?.settlementCode || ''
    ).trim();

    if (!expectedCode) {
      return next(new AppError("Aucun code de reversement n'est associé à cette commande. Demandez au vendeur de valider manuellement.", 400));
    }

    if (submittedCode !== expectedCode) {
      return next(new AppError('Code de reversement invalide. Vérifiez les 4 chiffres affichés dans la commande du vendeur.', 400));
    }

    ledger.status = 'cleared';
    ledger.clearedAt = new Date();
    ledger.clearedBy = 'driver_code';
    ledger.settlementCode = undefined;
    await ledger.save();

    let updatedDriverLedger = null;
    const driver = await User.findById(ledger.driver?._id || ledger.driver);
    if (driver) {
      driver.ledger = driver.ledger || {};
      driver.ledger.currentCashDebt = Math.max(0, (driver.ledger.currentCashDebt || 0) - ledger.amount);
      const maxDebt = driver.ledger.maxCashDebt || 50000;
      if (driver.ledger.currentCashDebt < maxDebt) {
        driver.ledger.isBlocked = false;
      }
      await driver.save();
      updatedDriverLedger = {
        currentCashDebt: driver.ledger.currentCashDebt,
        maxCashDebt: maxDebt,
        isBlocked: !!driver.ledger.isBlocked
      };
    }

    let updatedOrder = null;
    if (ledger.order?._id) {
      updatedOrder = await Order.findById(ledger.order._id).populate('customer seller driver');
      if (updatedOrder) {
        updatedOrder.settlementStatus = 'cleared';
        updatedOrder.settledAt = new Date();
        updatedOrder.settlementCode = undefined;
        updatedOrder.pickupCode = undefined;
        updatedOrder.deliveryCode = undefined;
        updatedOrder.codesGeneratedAt = undefined;
        updatedOrder.history.push({
          status: updatedOrder.status,
          comment: `Reversement de ${ledger.amount} FCFA confirmé par code vendeur`,
          timestamp: Date.now()
        });
        await updatedOrder.save();
      }
    }

    const io = req.app.get('socketio');
    if (io) {
      if (ledger.seller?._id) {
        io.to(ledger.seller._id.toString()).emit('ledger_updated', { ledgerId: ledger._id, status: 'cleared' });
      }
      if (ledger.driver?._id) {
        io.to(ledger.driver._id.toString()).emit('ledger_updated', {
          ledgerId: ledger._id,
          status: 'cleared',
          driverLedger: updatedDriverLedger
        });
      }
      if (updatedOrder) {
        io.to(updatedOrder.customer._id.toString()).emit('order_updated', sanitizeOrderForUser(updatedOrder, 'customer'));
        io.to(updatedOrder.seller._id.toString()).emit('order_updated', sanitizeOrderForUser(updatedOrder, 'seller'));
      }
    }

    if (ledger.seller?._id) {
      notificationService.sendNotification(
        ledger.seller._id,
        'Reversement confirmé par code',
        `${ledger.driver?.name || 'Le livreur'} a validé le code et soldé ${ledger.amount} FCFA pour la commande #${ledger.order?._id?.toString().slice(-6) || ''}.`,
        'ORDER_UPDATE',
        { orderId: ledger.order?._id?.toString() || '' }
      ).catch(() => {});
    }

    res.status(200).json({
      success: true,
      message: 'Reversement confirmé ! Votre ardoise a été mise à jour.',
      data: sanitizeLedgerForUser(ledger, req.user.role),
      driverLedger: updatedDriverLedger
    });
  } catch (error) {
    next(error);
  }
};

/**
 * @desc    Confirmer manuellement la réception physique du paiement (Secours Vendeur/Admin)
 * @route   PATCH /api/v1/ledger/:id/clear
 * @access  Private (Seller/Admin Only)
 */
exports.clearLedgerEntry = async (req, res, next) => {
  try {
    const ledger = await Ledger.findById(req.params.id);

    if (!ledger) {
      return next(new AppError('Entrée introuvable', 404));
    }

    if (
      ledger.seller.toString() !== req.user._id.toString() &&
      req.user.role !== 'admin' &&
      req.user.role !== 'superadmin'
    ) {
      return next(new AppError("Vous n'êtes pas autorisé à valider ce paiement", 403));
    }

    if (ledger.status === 'cleared') {
      return next(new AppError('Ce paiement a déjà été régularisé', 400));
    }

    ledger.status = 'cleared';
    ledger.clearedAt = Date.now();
    ledger.clearedBy = req.user.role === 'seller' ? 'seller_manual' : 'admin';
    ledger.settlementCode = undefined;
    await ledger.save();

    const driver = await User.findById(ledger.driver);
    if (driver) {
      driver.ledger = driver.ledger || {};
      driver.ledger.currentCashDebt = Math.max(0, (driver.ledger.currentCashDebt || 0) - ledger.amount);

      const maxDebt = driver.ledger.maxCashDebt || 50000;
      if (driver.ledger.currentCashDebt < maxDebt) {
        driver.ledger.isBlocked = false;
        logger.info(`[LEDGER] Driver ${driver.email} débloqué suite à régularisation.`);
      }

      await driver.save();
    }

    if (ledger.order) {
      const updatedOrder = await Order.findById(ledger.order).populate('customer seller driver');
      if (updatedOrder) {
        updatedOrder.settlementStatus = 'cleared';
        updatedOrder.settledAt = new Date();
        updatedOrder.settlementCode = undefined;
        updatedOrder.pickupCode = undefined;
        updatedOrder.deliveryCode = undefined;
        updatedOrder.codesGeneratedAt = undefined;
        updatedOrder.history.push({
          status: updatedOrder.status,
          comment: `Reversement de ${ledger.amount} FCFA validé par le vendeur`,
          timestamp: Date.now()
        });
        await updatedOrder.save();

        const io = req.app.get('socketio');
        if (io) {
          io.to(updatedOrder.seller._id.toString()).emit('order_updated', sanitizeOrderForUser(updatedOrder, 'seller'));
          io.to(ledger.driver.toString()).emit('ledger_updated', { ledgerId: ledger._id, status: 'cleared' });
        }
      }
    }

    res.status(200).json({
      success: true,
      message: 'Paiement régularisé avec succès',
      data: sanitizeLedgerForUser(ledger, req.user.role)
    });
  } catch (error) {
    next(error);
  }
};

/**
 * @desc    Récupérer les statistiques globales de l'ardoise (Pour Dashboard)
 */
exports.getLedgerStats = async (req, res, next) => {
  try {
    const matchFilter = ['driver', 'courier'].includes(req.user.role)
      ? { driver: req.user._id, status: 'pending' }
      : { seller: req.user._id, status: 'pending' };

    const stats = await Ledger.aggregate([
      { $match: matchFilter },
      { $group: { _id: null, totalPending: { $sum: '$amount' }, count: { $sum: 1 } } }
    ]);

    res.status(200).json({
      success: true,
      data: stats[0] || { totalPending: 0, count: 0 }
    });
  } catch (error) {
    next(error);
  }
};
