// src/controllers/userController.js
// CONTROLEUR UTILISATEUR - Gestion Profil & Disponibilite
// CSCSM Level: Bank Grade (Modularisé)

const User = require('../models/User');
const Product = require('../models/Product');
const POI = require('../models/POI');
const userService = require('../services/userService');
const authService = require('../services/authService');
const { clearRefreshTokenCookie } = require('../utils/tokenService');
const { successResponse } = require('../utils/responseHandler');
const AppError = require('../utils/AppError');
const { getOrCreateSellerSlug } = require('./userShareController');
const { ACTIVE_SELLER_FILTER } = require('../utils/productHelpers');
const { computeShopOpenState, validateAndNormalizeWeeklyHours } = require('../utils/shopStatusHelper');

const getProfile = async (req, res, next) => {
  try {
    const user = await userService.getUserProfile(req.user._id);
    if (user && user.role === 'seller' && !user.shopSlug) {
      await getOrCreateSellerSlug(user);
    }
    const payload = typeof user?.toObject === 'function' ? user.toObject() : { ...user };
    if (payload.role === 'seller') {
      payload.shopLiveStatus = computeShopOpenState(payload);
    }
    return successResponse(res, payload, 'Profil recupere');
  } catch (error) {
    return next(error);
  }
};

const updateProfile = async (req, res, next) => {
  try {
    const allowedUpdates = ['name', 'phone', 'vehicle', 'hasFollowedFB'];
    const updates = Object.keys(req.body);
    const isValidOperation = updates.every(update => allowedUpdates.includes(update));

    if (!isValidOperation) throw new AppError('Mise a jour non autorisee', 400);

    const user = await userService.updateProfile(req.user._id, req.body);
    return successResponse(res, user, 'Profil mis a jour');
  } catch (error) {
    return next(error);
  }
};

const uploadProfilePicture = async (req, res, next) => {
  try {
    if (!req.file) throw new AppError("Aucune image fournie", 400);
    const user = await userService.uploadProfilePicture(req.user._id, req.file);
    return successResponse(res, { profilePicture: user.profilePicture }, 'Photo de profil mise a jour');
  } catch (error) {
    return next(error);
  }
};

const deleteAccount = async (req, res, next) => {
  try {
    await userService.anonymizeAccount(req.user._id);
    
    // Purge de la session
    clearRefreshTokenCookie(res);
    const redisClient = require('../config/redis');
    try { await redisClient.del(`auth:user:${req.user._id}`); } catch(e) {}

    const io = req.app.get('socketio');
    if (io) {
      io.emit('marketplace_updated', { sellerId: req.user._id, isDeleted: true });
      io.emit('poi_updated', { action: 'refresh' });
    }

    return successResponse(res, null, 'Compte supprime definitivement');
  } catch (error) {
    return next(error);
  }
};

const updateAvailability = async (req, res, next) => {
  try {
    const { isAvailable } = req.body;
    
    if (typeof isAvailable !== 'boolean') {
      throw new AppError('Statut de disponibilite invalide', 400);
    }

    const user = await authService.updateAvailability(req.user._id, isAvailable);

    return successResponse(res, {
      isAvailable: user.isAvailable,
      totalRides: user.totalRides,
      totalEarnings: user.totalEarnings,
      rating: user.rating
    }, `Vous etes maintenant ${isAvailable ? 'en service' : 'hors ligne'}`);
  } catch (error) {
    return next(error);
  }
};

const updateShopLocation = async (req, res, next) => {
  try {
    const { coordinates, address, locationPrecision } = req.body;

    if (req.user.role !== 'seller') {
      throw new AppError('Seuls les vendeurs peuvent définir la localisation de leur boutique.', 403);
    }

    if (!coordinates || !Array.isArray(coordinates) || coordinates.length !== 2) {
      throw new AppError('Coordonnées invalides. Un tableau [longitude, latitude] est requis.', 400);
    }

    const [longitude, latitude] = coordinates.map(Number);

    if (isNaN(longitude) || isNaN(latitude)) {
      throw new AppError('Les coordonnées doivent être des nombres valides.', 400);
    }

    // Validation géographique stricte pour l'index 2dsphere
    if (longitude < -180 || longitude > 180 || latitude < -90 || latitude > 90) {
      throw new AppError('Coordonnées géographiques hors limites.', 400);
    }

    if (!address || typeof address !== 'string' || address.trim() === '') {
      throw new AppError('L\'adresse de la boutique est requise.', 400);
    }

    const cleanAddress = address.trim().slice(0, 220);
    const cleanPrecision = typeof locationPrecision === 'string'
      ? locationPrecision.trim().slice(0, 140)
      : '';

    const fullAddress = cleanPrecision && !cleanAddress.toLowerCase().includes(cleanPrecision.toLowerCase())
      ? `${cleanAddress} — ${cleanPrecision}`
      : cleanAddress;

    const user = await User.findByIdAndUpdate(
      req.user._id,
      {
        currentLocation: {
          type: 'Point',
          coordinates: [longitude, latitude]
        },
        address: fullAddress,
        locationPrecision: cleanPrecision
      },
      { new: true, runValidators: true }
    ).select('name email role currentLocation address locationPrecision shopName shopSlug');

    // AUTOMATISATION : Enregistrement de la boutique sur la carte (autorise les emplacements partagés / immeubles / POI)
    const poiName = user.shopName || user.name || 'Boutique Yely';
    const poiPayload = {
      name: poiName,
      latitude: latitude,
      longitude: longitude,
      address: fullAddress,
      locationPrecision: cleanPrecision,
      type: 'SHOP',
      sellerId: user._id,
      icon: 'Ionicons/storefront',
      iconColor: '#9b59b6',
      isActive: true
    };

    try {
      await POI.findOneAndUpdate(
        { sellerId: user._id },
        poiPayload,
        { upsert: true, new: true, runValidators: true }
      );
    } catch (poiErr) {
      if (poiErr?.code === 11000) {
        await POI.ensureMultiSellerIndexes();
        await POI.findOneAndUpdate(
          { sellerId: user._id },
          poiPayload,
          { upsert: true, new: true, runValidators: true }
        ).catch(() => {});
      }
    }

    try {
      const redisClient = require('../config/redis');
      await redisClient.del(`auth:user:${user._id}`);
    } catch (_) {}

    // Notification socket temps réel
    const io = req.app.get('socketio');
    if (io) {
      io.emit('poi_updated', { action: 'create' });
    }

    return successResponse(res, user, 'Localisation de la boutique mise à jour avec succès.');
  } catch (error) {
    return next(error);
  }
};

const updateShopStatus = async (req, res, next) => {
  try {
    if (req.user.role !== 'seller') {
      throw new AppError('Seuls les vendeurs peuvent gérer le statut de leur boutique.', 403);
    }

    const user = await User.findById(req.user._id);
    if (!user) throw new AppError('Utilisateur introuvable.', 404);

    const { mode, scheduleEnabled, weeklyHours, manualClosedReason } = req.body || {};
    const currentStatus = user.shopStatus || {};

    const nextScheduleEnabled =
      scheduleEnabled !== undefined ? Boolean(scheduleEnabled) : Boolean(currentStatus.scheduleEnabled);

    const allowedModes = ['auto', 'manual_open', 'manual_closed'];
    let nextMode = allowedModes.includes(mode) ? mode : (currentStatus.mode || 'manual_open');
    if (!nextScheduleEnabled && nextMode === 'auto') {
      nextMode = 'manual_open';
    }

    const nextWeeklyHours =
      weeklyHours !== undefined
        ? validateAndNormalizeWeeklyHours(weeklyHours)
        : validateAndNormalizeWeeklyHours(currentStatus.weeklyHours);

    const nextReason =
      manualClosedReason !== undefined
        ? String(manualClosedReason || '').trim().slice(0, 120)
        : (currentStatus.manualClosedReason || '');

    user.shopStatus = {
      mode: nextMode,
      scheduleEnabled: nextScheduleEnabled,
      weeklyHours: nextWeeklyHours,
      manualClosedReason: nextMode === 'manual_closed' ? nextReason : ''
    };

    await user.save({ validateBeforeSave: false });

    try {
      const redisClient = require('../config/redis');
      await redisClient.del(`auth:user:${user._id}`);
    } catch (_) {}

    const userObj = user.toObject();
    delete userObj.password;
    delete userObj.__v;
    const shopLiveStatus = computeShopOpenState(userObj);
    userObj.shopLiveStatus = shopLiveStatus;

    const io = req.app.get('socketio');
    if (io) {
      io.emit('shop_status_updated', {
        sellerId: user._id.toString(),
        shopStatus: userObj.shopStatus,
        shopLiveStatus
      });
    }

    return successResponse(
      res,
      {
        user: userObj,
        shopStatus: userObj.shopStatus,
        shopLiveStatus
      },
      shopLiveStatus.isShopOpen
        ? 'Votre boutique est maintenant ouverte.'
        : 'Votre boutique est maintenant fermée.'
    );
  } catch (error) {
    return next(error);
  }
};

const getSellers = async (req, res, next) => {
  try {
    const { search } = req.query;
    const query = { ...ACTIVE_SELLER_FILTER };
    if (search) {
      query.name = { $regex: search.trim(), $options: 'i' };
    }
    const sellers = await User.find(query).select('name profilePicture rating shopStatus');
    const sellersWithCount = await Promise.all(sellers.map(async (seller) => {
      const count = await Product.countDocuments({ seller: seller._id, isActive: true });
      const obj = seller.toObject();
      return {
        ...obj,
        shopLiveStatus: computeShopOpenState(obj),
        productCount: count
      };
    }));
    return successResponse(res, sellersWithCount, 'Vendeurs récupérés avec succès');
  } catch (error) {
    return next(error);
  }
};

const getSellerProfile = async (req, res, next) => {
  try {
    const idOrSlug = req.params.id;
    let query = { ...ACTIVE_SELLER_FILTER };
    
    const mongoose = require('mongoose');
    if (mongoose.Types.ObjectId.isValid(idOrSlug)) {
      query._id = idOrSlug;
    } else {
      query.shopSlug = idOrSlug;
    }

    const seller = await User.findOne(query).select('name profilePicture rating email phone shopSlug shopStatus role isBanned isDeleted');
    if (!seller) {
      throw new AppError('Vendeur introuvable', 404);
    }
    if (!seller.shopSlug) {
      await getOrCreateSellerSlug(seller);
    }
    const count = await Product.countDocuments({ seller: seller._id, isActive: true });
    const sellerObj = seller.toObject();
    const shopLiveStatus = computeShopOpenState(sellerObj);
    return successResponse(res, {
      ...sellerObj,
      shopLiveStatus,
      productCount: count
    }, 'Profil vendeur récupéré');
  } catch (error) {
    return next(error);
  }
};

const updatePassword = async (req, res, next) => {
  try {
    const { currentPassword, newPassword } = req.body;
    await userService.updatePassword(req.user._id, currentPassword, newPassword);
    return successResponse(res, null, 'Votre mot de passe a ete modifie avec succes.');
  } catch (error) {
    return next(error);
  }
};

const verifyIdentity = async (req, res, next) => {
  try {
    const userId = req.user._id;
    const { vehicleType, vehicleModel, vehiclePlate, vehicleColor, model, plate, color } = req.body;
    const normalizedType = vehicleType ? String(vehicleType).trim().toLowerCase() : '';

    if (!['driver', 'courier'].includes(req.user.role)) {
      throw new AppError('Seuls les chauffeurs et livreurs peuvent soumettre une vérification d\'identité.', 403);
    }

    if (normalizedType && !['tvs', 'apsonic', 'moto'].includes(normalizedType)) {
      throw new AppError('Type de véhicule invalide. Doit être TVS, Apsonic ou Moto.', 400);
    }

    const user = await User.findById(userId);
    if (!user) throw new AppError('Utilisateur introuvable.', 404);

    const updateData = {};
    const effectiveType = normalizedType || (user.role === 'courier' ? 'moto' : '');
    if (effectiveType) updateData['vehicle.type'] = effectiveType;
    const resolvedModel = vehicleModel || model;
    const resolvedColor = user.role === 'courier'
      ? ''
      : (vehicleColor || color || (resolvedModel && !['tvs', 'apsonic', 'moto'].includes(String(resolvedModel).trim().toLowerCase()) ? resolvedModel : ''));
    const resolvedPlate = vehiclePlate || plate;
    if (resolvedColor) updateData['vehicle.color'] = String(resolvedColor).trim();
    if (resolvedPlate !== undefined) updateData['vehicle.plate'] = String(resolvedPlate).trim();
    if (user.role === 'courier') {
      updateData['vehicle.model'] = 'Moto 2 roues';
      updateData['vehicle.color'] = '';
    } else if (resolvedModel) {
      updateData['vehicle.model'] = String(resolvedModel).trim();
    } else if (effectiveType) {
      updateData['vehicle.model'] = effectiveType === 'apsonic' ? 'Apsonic' : 'TVS';
    }

    const logger = require('../config/logger');
    logger.info(`[VERIFY_IDENTITY] Soumission chauffeur ${userId} - bodyKeys=[${Object.keys(req.body || {}).join(',')}] type=${normalizedType || 'none'} hasColor=${Boolean(resolvedColor)} hasPlate=${Boolean(resolvedPlate)}`);

    // Upload sur Cloudinary si des fichiers sont fournis
    if (req.files) {
      const cloudinary = require('../config/cloudinary');
      const fs = require('fs');

      if (req.files.idCardFront && req.files.idCardFront[0]) {
        const file = req.files.idCardFront[0];
        const result = await cloudinary.uploader.upload(file.path, {
          folder: 'yely/verifications',
          transformation: [{ width: 1200, height: 900, crop: 'limit' }]
        });
        updateData['documents.idCardFront'] = result.secure_url;
        if (fs.existsSync(file.path)) fs.unlinkSync(file.path);
      }

      if (req.files.idCardBack && req.files.idCardBack[0]) {
        const file = req.files.idCardBack[0];
        const result = await cloudinary.uploader.upload(file.path, {
          folder: 'yely/verifications',
          transformation: [{ width: 1200, height: 900, crop: 'limit' }]
        });
        updateData['documents.idCardBack'] = result.secure_url;
        if (fs.existsSync(file.path)) fs.unlinkSync(file.path);
      }
    }

    const finalFront = updateData['documents.idCardFront'] || user.documents?.idCardFront;
    const finalBack = updateData['documents.idCardBack'] || user.documents?.idCardBack;
    const finalType = updateData['vehicle.type'] || user.vehicle?.type;

    if (finalFront && finalBack && finalType) {
      updateData.verificationStatus = 'pending';
    }

    const updatedUser = await User.findByIdAndUpdate(
      userId,
      { $set: updateData },
      { new: true, runValidators: true, select: '-password -__v' }
    );

    try { await require('../config/redis').del(`auth:user:${userId}`); } catch (_) {}

    if (updateData.verificationStatus === 'pending') {
      try {
        const notificationService = require('../services/notificationService');
        const emailService = require('../services/emailService');
        const admins = await User.find({ role: { $in: ['superadmin', 'admin'] } }).select('email name');
        for (const admin of admins) {
          notificationService.sendNotification(
            admin._id.toString(),
            'Nouvelle Demande de Vérification',
            `${updatedUser.name || 'Un chauffeur'} a soumis ses documents d'identité pour validation.`,
            'IDENTITY_SUBMITTED',
            { driverId: updatedUser._id.toString() }
          ).catch(() => {});

          if (admin.email) {
            emailService.sendIdentitySubmittedToAdmin(admin.email, admin.name, updatedUser).catch(() => {});
          }
        }
      } catch (_) {}
    }

    return successResponse(res, updatedUser, 'Demande de vérification enregistrée avec succès.');
  } catch (error) {
    if (req.files) {
      const fs = require('fs');
      Object.values(req.files).flat().forEach(file => {
        if (fs.existsSync(file.path)) fs.unlinkSync(file.path);
      });
    }
    return next(error);
  }
};

module.exports = { 
  getProfile, 
  updateProfile, 
  uploadProfilePicture,
  deleteAccount,
  updateAvailability,
  updateShopLocation,
  updateShopStatus,
  getSellers,
  getSellerProfile,
  updatePassword,
  verifyIdentity
};