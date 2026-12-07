// src/services/userService.js
// SERVICE UTILISATEUR - Logique d'Identité & Audit
// CSCSM Level: Bank Grade

const User = require('../models/User');
const Product = require('../models/Product');
const POI = require('../models/POI');
const AuditLog = require('../models/AuditLog');
const AppError = require('../utils/AppError');
const cloudinary = require('../config/cloudinary');
const fs = require('fs');

const authService = require('./authService');

const getUserProfile = async (userId) => {
  const user = await User.findById(userId).select('-password -__v');
  if (!user) throw new AppError('Utilisateur introuvable.', 404);

  if (['driver', 'courier', 'seller'].includes(user.role)) {
    return await authService.resolveUserSubscription(user);
  }

  return user;
};

const updateProfile = async (userId, updateData) => {
  if (updateData.email || updateData.phone) {
    const existing = await User.findOne({
      $and: [
        { _id: { $ne: userId } },
        { $or: [
          { email: updateData.email || 'null' },
          { phone: updateData.phone || 'null' }
        ]}
      ]
    });
    
    if (existing) {
      const field = existing.email === updateData.email ? 'email' : 'téléphone';
      throw new AppError(`Cet ${field} est déjà utilisé.`, 409);
    }
  }

  const setPayload = { ...updateData };
  if (setPayload.vehicle && typeof setPayload.vehicle === 'object') {
    const vehicleFields = setPayload.vehicle;
    delete setPayload.vehicle;
    for (const [key, val] of Object.entries(vehicleFields)) {
      if (val !== undefined) {
        if (key === 'type') {
          const normalizedType = String(val).trim().toLowerCase();
          if (!['tvs', 'apsonic', 'salonie', 'moto'].includes(normalizedType)) {
            throw new AppError('Type de véhicule invalide (TVS, Apsonic ou Moto attendu).', 400);
          }
          setPayload['vehicle.type'] = normalizedType;
          if (!vehicleFields.model) {
            setPayload['vehicle.model'] = normalizedType === 'moto' ? 'Moto 2 roues' : (normalizedType === 'apsonic' ? 'Apsonic' : 'TVS');
          }
        } else {
          setPayload[`vehicle.${key}`] = typeof val === 'string' ? val.trim() : val;
        }
      }
    }
  }

  // CORRECTION SENIOR: Retrait de .populate() inutile et préservation des sous-champs vehicle.*
  const user = await User.findByIdAndUpdate(
    userId,
    { $set: setPayload },
    { new: true, runValidators: true, select: '-password -__v' }
  );

  try {
    const redisClient = require('../config/redis');
    await redisClient.del(`auth:user:${userId}`);
  } catch (_) {}

  await AuditLog.create({
    actor: userId,
    action: 'UPDATE_PROFILE',
    target: userId,
    details: `Champs modifiés: ${Object.keys(updateData).join(', ')}`
  }).catch(() => {});

  return user;
};

const uploadProfilePicture = async (userId, file) => {
  const user = await User.findById(userId);
  if (!user) throw new AppError('Utilisateur introuvable.', 404);

  try {
    if (user.profilePicture && user.profilePicture.includes('cloudinary.com')) {
      const publicIdMatch = user.profilePicture.match(/\/v\d+\/([^/.]+)\./);
      if (publicIdMatch && publicIdMatch[1]) {
        await cloudinary.uploader.destroy(publicIdMatch[1]).catch(() => console.log('Ancienne photo non trouvée'));
      }
    }

    const result = await cloudinary.uploader.upload(file.path, {
      folder: 'yely/profiles',
      transformation: [{ width: 500, height: 500, crop: 'fill' }]
    });

    user.profilePicture = result.secure_url;
    await user.save();

    if (fs.existsSync(file.path)) fs.unlinkSync(file.path);

    return user;
  } catch (error) {
    if (file && fs.existsSync(file.path)) fs.unlinkSync(file.path);
    throw new AppError("Échec de l'upload de l'image.", 500);
  }
};

const anonymizeAccount = async (userId) => {
  const user = await User.findById(userId);
  if (!user) throw new AppError('Utilisateur introuvable.', 404);

  const randomSuffix = Math.random().toString(36).substring(2, 10);

  user.name = 'Utilisateur Supprimé';
  user.email = `deleted_${userId}_${randomSuffix}@yely.local`;
  user.phone = `DEL_${randomSuffix}`;
  user.profilePicture = '';
  user.isAvailable = false;
  user.isDeleted = true;
  user.fcmToken = null;
  user.password = await require('bcrypt').hash(randomSuffix, 10);

  if (user.vehicle) {
    user.vehicle.plate = 'DELETED';
  }

  await user.save({ validateBeforeSave: false });

  await Product.updateMany({ seller: userId }, { $set: { isActive: false } }).catch(() => {});
  await POI.updateMany({ sellerId: userId }, { $set: { isActive: false } }).catch(() => {});

  await AuditLog.create({
    actor: userId,
    action: 'DELETE_ACCOUNT',
    target: userId,
    details: 'Compte anonymisé (Soft Delete) à la demande de l\'utilisateur.'
  }).catch(() => {});

  return true;
};

const updatePassword = async (userId, currentPassword, newPassword) => {
  const user = await User.findById(userId).select('+password');
  if (!user) throw new AppError('Utilisateur introuvable.', 404);

  const isMatch = await user.comparePassword(currentPassword);
  if (!isMatch) throw new AppError('Le mot de passe actuel est incorrect.', 400);

  const isSame = await user.comparePassword(newPassword);
  if (isSame) throw new AppError("Le nouveau mot de passe doit etre different de l'ancien.", 400);

  user.password = newPassword;
  await user.save();

  await AuditLog.create({
    actor: userId,
    action: 'UPDATE_PASSWORD',
    target: userId,
    details: 'Mise a jour securisee du mot de passe.'
  }).catch(() => {});

  return true;
};

module.exports = {
  getUserProfile,
  updateProfile,
  uploadProfilePicture,
  anonymizeAccount,
  updatePassword
};
