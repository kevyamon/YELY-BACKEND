//src/middleware/authMiddleware.js
// AUTHENTIFICATION FORTERESSE - Validation ObjectId, RBAC, Anti-tampering, Blacklist Redis
// STANDARD: Bank Grade

const mongoose = require('mongoose');
const User = require('../models/User');
const redisClient = require('../config/redis');
const { verifyAccessToken, hashToken, cleanTokenString } = require('../utils/tokenService');
const AppError = require('../utils/AppError');
const logger = require('../config/logger');

const isValidObjectId = (id) => {
  return mongoose.Types.ObjectId.isValid(id) && 
         new mongoose.Types.ObjectId(id).toString() === id;
};

const protect = async (req, res, next) => {
  try {
    let token;
    if (req.headers.authorization && req.headers.authorization.startsWith('Bearer')) {
      token = req.headers.authorization.split(' ')[1];
    } else if (req.query && req.query.token) {
      token = req.query.token;
    }

    if (!token || token === 'undefined' || token === 'null') {
      throw new AppError('Vous n\'êtes pas connecté. Veuillez vous connecter.', 401);
    }

    const cleanToken = cleanTokenString(token);
    const hashedToken = hashToken(cleanToken);

    // MIGRATION REDIS : Lecture instantanée en RAM
    const isBlacklisted = await redisClient.get(`blacklist:${hashedToken}`);
    if (isBlacklisted) {
      logger.warn(`[AUTH SECURITY] Tentative d'utilisation d'un token révoqué - IP: ${req.ip}`);
      throw new AppError('Session expirée ou révoquée. Veuillez vous reconnecter.', 401);
    }

    let decoded;
    try {
      decoded = verifyAccessToken(token);
    } catch (jwtError) {
      if (jwtError.name === 'TokenExpiredError') throw new AppError('Votre session a expiré. Veuillez vous reconnecter.', 401);
      throw new AppError('Token invalide.', 401);
    }

    if (!isValidObjectId(decoded.userId)) {
      logger.warn(`[AUTH SECURITY] ObjectId malformé détecté: ${decoded.userId} - IP: ${req.ip}`);
      throw new AppError('Token corrompu.', 401);
    }

    const user = await User.findById(decoded.userId).select('-password -__v').lean();
      
    if (!user) {
      throw new AppError('L\'utilisateur appartenant à ce token n\'existe plus.', 401);
    }

    if (user.isDeleted) {
      throw new AppError('Ce compte a été supprimé.', 401);
    }

    if (user.isBanned) {
      logger.warn(`[AUTH BAN] Tentative d'accès par utilisateur banni: ${user.email}`);
      throw new AppError(`Compte suspendu: ${user.banReason || 'Raison non spécifiée'}`, 403);
    }

    if (decoded.role && decoded.role !== user.role) {
      logger.info(`[AUTH SYNC] Rôle Token différent de la DB pour ${user.email}.`);
    }

    req.user = user;
    next();

  } catch (error) {
    next(error);
  }
};

const authorize = (...roles) => {
  return (req, res, next) => {
    if (!roles.includes(req.user.role)) {
      logger.warn(`[AUTH FORBIDDEN] ${req.user.email} (${req.user.role}) a tenté d'accéder à une route ${roles.join('/')}`);
      return next(new AppError('Vous n\'avez pas la permission d\'effectuer cette action.', 403));
    }
    next();
  };
};

const optionalAuth = async (req, res, next) => {
  try {
    let token;
    if (req.headers.authorization && req.headers.authorization.startsWith('Bearer')) {
      token = req.headers.authorization.split(' ')[1];
    }

    if (!token) return next();

    const cleanToken = cleanTokenString(token);
    const hashedToken = hashToken(cleanToken);
    
    // MIGRATION REDIS : Lecture instantanée en RAM
    const isBlacklisted = await redisClient.get(`blacklist:${hashedToken}`);
    if (isBlacklisted) return next();

    const decoded = verifyAccessToken(token);
    
    // VÉRIFICATION AJOUTÉE : On protège la base de données contre les identifiants malformés
    if (!isValidObjectId(decoded.userId)) {
      return next();
    }

    const user = await User.findById(decoded.userId).select('name email role isBanned isDeleted').lean();

    if (user && !user.isBanned && !user.isDeleted) {
      req.user = user;
    }
    next();
  } catch (error) {
    next(); 
  }
};

const requireActiveSubscription = async (req, res, next) => {
  try {
    const user = req.user;
    if (!user) {
      throw new AppError('Vous n\'êtes pas connecté. Veuillez vous connecter.', 401);
    }

    // L'abonnement ne concerne que les chauffeurs, livreurs et vendeurs
    if (['driver', 'courier', 'seller'].includes(user.role)) {
      // Si un chauffeur repasse offline (isAvailable: false), on l'autorise sans abonnement
      if (req.body && req.body.isAvailable === false) {
        return next();
      }

      // Recharger l'utilisateur de la base de données pour avoir le dernier statut d'abonnement en DB
      const fullUser = await User.findById(user._id);
      if (!fullUser) {
        throw new AppError('Utilisateur introuvable.', 404);
      }

      // Synchroniser avec l'heure réelle du serveur (anti time tampering)
      if (typeof fullUser.syncSubscription === 'function') {
        fullUser.syncSubscription();
        await fullUser.save({ validateBeforeSave: false });
      }

      // Vérifier si le superadmin a activé l'accès libre global
      const Settings = require('../models/Settings');
      const settings = await Settings.findOne();
      const hasFreeAccess = settings?.isGlobalFreeAccess || false;

      if (!fullUser.subscription?.isActive && !hasFreeAccess) {
        throw new AppError('Votre abonnement a expiré. Veuillez le renouveler pour continuer.', 403);
      }
    }
    next();
  } catch (error) {
    next(error);
  }
};

module.exports = { 
  protect, 
  authorize, 
  optionalAuth,
  isValidObjectId,
  requireActiveSubscription
};