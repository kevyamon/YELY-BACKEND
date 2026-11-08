// src/services/surveyService.js
// SERVICE D'ENQUÊTES & CONTRÔLE ANTI-FRAUDE TERRAIN - Logique Métier & Audit
// CSCSM Level: Bank Grade

const AgentSurvey = require('../models/AgentSurvey');
const Agent = require('../models/Agent');
const User = require('../models/User');
const AppError = require('../utils/AppError');

// Barème des commissions (en FCFA)
const COMMISSIONS = {
  driver: 500, // Chauffeur de taxi communal / tricycle
  seller: 500, // Commerçant / Vendeur Marketplace
  rider: 250   // Usager / Passager
};

// Délai maximal (en heures) entre la création du compte Yély et la déclaration terrain
const MAX_REGISTRATION_HOURS = 48;

/**
 * Génère les variantes de numéros pour une recherche résiliente en base de données.
 * Supporte les formats avec et sans indicatif (+225, 10 chiffres, 9 chiffres).
 */
const buildPhoneSearchVariants = (rawPhone) => {
  if (!rawPhone) return [];
  const digits = String(rawPhone).replace(/\D/g, '');
  const variants = new Set();

  if (digits) {
    variants.add(digits);
    variants.add(`+${digits}`);

    // Cas spécifique Côte d'Ivoire (indicatif 225)
    if (digits.startsWith('225') && digits.length === 13) {
      const local10 = digits.substring(3);
      variants.add(local10);
      variants.add(`+225${local10}`);
      if (local10.startsWith('0')) variants.add(local10.substring(1));
    } else if (digits.length === 10) {
      variants.add(`+225${digits}`);
      variants.add(`225${digits}`);
      if (digits.startsWith('0')) variants.add(digits.substring(1));
    } else if (digits.length === 9) {
      variants.add(`0${digits}`);
      variants.add(`+2250${digits}`);
      variants.add(`2250${digits}`);
    }
  }

  return Array.from(variants);
};

/**
 * Enregistre un nouveau recensement terrain avec vérification anti-fraude immédiate.
 */
const submitSurvey = async ({ agentId, agentIp, surveyData }) => {
  const { targetType, answers, registry, accountVerification } = surveyData;

  if (!['driver', 'seller', 'rider'].includes(targetType)) {
    throw new AppError('Type de cible invalide (doit être chauffeur, commerçant ou usager).', 400);
  }

  const agent = await Agent.findById(agentId);
  if (!agent || !agent.isActive) {
    throw new AppError('Compte agent inactif ou introuvable.', 403);
  }

  const commissionAmount = COMMISSIONS[targetType] || 0;
  const declaredPhone = accountVerification?.declaredPhone?.trim() || registry?.phone?.trim() || '';
  const declaredEmail = accountVerification?.declaredEmail?.trim().toLowerCase() || '';
  const isAccountCreated = Boolean(accountVerification?.isAccountCreated);

  const phoneVariants = buildPhoneSearchVariants(declaredPhone);
  const suspicionFlags = [];

  // CONTRÔLE 1 : Détection de doublon déjà vérifié
  if (phoneVariants.length > 0) {
    const existingVerified = await AgentSurvey.findOne({
      $or: [
        { 'accountVerification.declaredPhone': { $in: phoneVariants } },
        { 'registry.phone': { $in: phoneVariants } }
      ],
      'accountVerification.verificationStatus': 'VERIFIED'
    }).lean();

    if (existingVerified) {
      suspicionFlags.push('NUMÉRO_DÉJÀ_RECENSÉ_ET_VALIDÉ');
    }
  }

  // CONTRÔLE 2 : Fréquence anormale de soumissions par le même agent
  const tenMinutesAgo = new Date(Date.now() - 10 * 60 * 1000);
  const recentCount = await AgentSurvey.countDocuments({
    agent: agentId,
    createdAt: { $gte: tenMinutesAgo }
  });
  if (recentCount >= 10) {
    suspicionFlags.push('FRÉQUENCE_SOUMISSION_ANORMALEMENT_ÉLEVÉE');
  }

  let verificationStatus = 'PENDING';
  let matchedUser = null;
  let rejectionReason = '';
  let commissionStatus = 'PENDING';

  // VÉRIFICATION EN BASE USER YÉLY
  if (isAccountCreated && (phoneVariants.length > 0 || declaredEmail)) {
    const userSearchConditions = [];
    if (phoneVariants.length > 0) userSearchConditions.push({ phone: { $in: phoneVariants } });
    if (declaredEmail) userSearchConditions.push({ email: declaredEmail });

    matchedUser = await User.findOne({ $or: userSearchConditions });

    if (!matchedUser) {
      verificationStatus = 'PENDING';
      rejectionReason = "Aucun compte correspondant trouvé pour l'instant dans la base de données Yély.";
    } else {
      // Vérification de la concordance de rôle
      const roleMatches = (
        (targetType === 'driver' && matchedUser.role === 'driver') ||
        (targetType === 'seller' && matchedUser.role === 'seller') ||
        (targetType === 'rider' && matchedUser.role === 'rider')
      );

      if (!roleMatches) {
        verificationStatus = 'PENDING';
        rejectionReason = `Rôle divergent : le compte trouvé est un ${matchedUser.role}, attendu : ${targetType}.`;
        suspicionFlags.push('ROLE_MISMATCH');
      } else if (matchedUser.isClaimed) {
        verificationStatus = 'PENDING';
        rejectionReason = 'Ce compte utilisateur a déjà été rattaché et validé sur le terrain.';
        suspicionFlags.push('USER_ALREADY_CLAIMED');
      } else {
        // Vérification de l'ancienneté du compte (anti-fraude par vieux comptes)
        const hoursSinceCreation = (Date.now() - matchedUser.createdAt.getTime()) / (1000 * 60 * 60);
        if (hoursSinceCreation > MAX_REGISTRATION_HOURS) {
          verificationStatus = 'PENDING';
          rejectionReason = `Compte créé il y a plus de ${MAX_REGISTRATION_HOURS}h. Arbitrage administrateur requis.`;
          suspicionFlags.push('COMPTE_ANCIEN_DÉPASSANT_DÉLAI');
        } else {
          // VALIDATION RÉUSSIE
          verificationStatus = 'VERIFIED';
          commissionStatus = 'VALIDATED';
          matchedUser.isClaimed = true;
          await matchedUser.save();

          // Crédit immédiat de la prime à l'agent
          await Agent.findByIdAndUpdate(agentId, {
            $inc: { totalEarned: commissionAmount }
          });
        }
      }
    }
  } else {
    verificationStatus = 'NO_ACCOUNT';
    rejectionReason = "Compte non encore créé sur l'application Yély.";
  }

  // Enregistrement pérenne de la fiche
  const survey = await AgentSurvey.create({
    agent: agentId,
    targetType,
    answers: answers || {},
    registry: registry || {},
    accountVerification: {
      declaredPhone,
      declaredEmail,
      isAccountCreated,
      matchedUser: matchedUser ? matchedUser._id : null,
      verificationStatus,
      verifiedAt: verificationStatus === 'VERIFIED' ? new Date() : null,
      rejectionReason
    },
    commission: {
      amount: commissionAmount,
      status: commissionStatus
    },
    fraudDetection: {
      isDuplicate: suspicionFlags.length > 0,
      suspicionFlags,
      agentIp: agentIp || ''
    }
  });

  return { survey, verificationStatus, rejectionReason, commissionAmount };
};

/**
 * Permet à l'agent de relancer la vérification d'une fiche en attente.
 */
const reverifySurvey = async ({ surveyId, agentId }) => {
  const survey = await AgentSurvey.findOne({ _id: surveyId, agent: agentId });
  if (!survey) throw new AppError('Fiche de recensement introuvable.', 404);

  if (survey.accountVerification.verificationStatus === 'VERIFIED') {
    return { survey, message: 'Cette fiche est déjà confirmée et validée.' };
  }

  const phoneVariants = buildPhoneSearchVariants(survey.accountVerification.declaredPhone || survey.registry.phone);
  const declaredEmail = survey.accountVerification.declaredEmail;

  if (phoneVariants.length === 0 && !declaredEmail) {
    throw new AppError('Aucun numéro de téléphone ni email renseigné pour la vérification.', 400);
  }

  const userConditions = [];
  if (phoneVariants.length > 0) userConditions.push({ phone: { $in: phoneVariants } });
  if (declaredEmail) userConditions.push({ email: declaredEmail });

  const matchedUser = await User.findOne({ $or: userConditions });
  if (!matchedUser) {
    return { 
      survey, 
      verified: false, 
      message: "Toujours aucun compte correspondant trouvé dans la base de données Yély." 
    };
  }

  const roleMatches = (
    (survey.targetType === 'driver' && matchedUser.role === 'driver') ||
    (survey.targetType === 'seller' && matchedUser.role === 'seller') ||
    (survey.targetType === 'rider' && matchedUser.role === 'rider')
  );

  if (!roleMatches) {
    return {
      survey,
      verified: false,
      message: `Rôle divergent : le compte trouvé est enregistré comme ${matchedUser.role}.`
    };
  }

  if (matchedUser.isClaimed && String(survey.accountVerification.matchedUser) !== String(matchedUser._id)) {
    return {
      survey,
      verified: false,
      message: 'Ce compte utilisateur a déjà été parrainé par un autre enregistrement.'
    };
  }

  // Validation
  matchedUser.isClaimed = true;
  await matchedUser.save();

  survey.accountVerification.matchedUser = matchedUser._id;
  survey.accountVerification.verificationStatus = 'VERIFIED';
  survey.accountVerification.verifiedAt = new Date();
  survey.accountVerification.rejectionReason = '';
  survey.commission.status = 'VALIDATED';
  await survey.save();

  // Crédit de la commission
  await Agent.findByIdAndUpdate(agentId, {
    $inc: { totalEarned: survey.commission.amount }
  });

  return { survey, verified: true, message: 'Compte confirmé avec succès ! Commission créditée.' };
};

/**
 * Récupère les recensements d'un agent avec filtres et pagination.
 */
const getSurveysByAgent = async ({ agentId, targetType, status, page = 1, limit = 20 }) => {
  const query = { agent: agentId };
  if (targetType) query.targetType = targetType;
  if (status) query['accountVerification.verificationStatus'] = status;

  const skip = (Math.max(1, page) - 1) * limit;
  const [surveys, total] = await Promise.all([
    AgentSurvey.find(query).sort({ createdAt: -1 }).skip(skip).limit(Number(limit)).lean(),
    AgentSurvey.countDocuments(query)
  ]);

  return { surveys, total, page: Number(page), pages: Math.ceil(total / limit) };
};

/**
 * Récupère les métriques globales et de répartition de l'agent.
 */
const getAgentDashboardStats = async (agentId) => {
  const [agent, driverCount, sellerCount, riderCount, verifiedCount, pendingCount, recentSurveys] = await Promise.all([
    Agent.findById(agentId).lean(),
    AgentSurvey.countDocuments({ agent: agentId, targetType: 'driver' }),
    AgentSurvey.countDocuments({ agent: agentId, targetType: 'seller' }),
    AgentSurvey.countDocuments({ agent: agentId, targetType: 'rider' }),
    AgentSurvey.countDocuments({ agent: agentId, 'accountVerification.verificationStatus': 'VERIFIED' }),
    AgentSurvey.countDocuments({ agent: agentId, 'accountVerification.verificationStatus': { $in: ['PENDING', 'NO_ACCOUNT'] } }),
    AgentSurvey.find({ agent: agentId }).sort({ createdAt: -1 }).limit(10).lean()
  ]);

  return {
    agent,
    stats: {
      totalSurveys: driverCount + sellerCount + riderCount,
      driverCount,
      sellerCount,
      riderCount,
      verifiedCount,
      pendingCount
    },
    recentSurveys
  };
};

/**
 * Récupère la liste complète des enquêtes pour l'audit administrateur anti-fraude.
 */
const getAdminAudits = async ({ targetType, status, search, page = 1, limit = 25 }) => {
  const query = {};
  if (targetType) query.targetType = targetType;
  if (status) query['accountVerification.verificationStatus'] = status;
  if (search) {
    query.$or = [
      { 'registry.fullName': { $regex: search, $options: 'i' } },
      { 'registry.phone': { $regex: search, $options: 'i' } },
      { 'registry.shopName': { $regex: search, $options: 'i' } },
      { 'accountVerification.declaredPhone': { $regex: search, $options: 'i' } }
    ];
  }

  const skip = (Math.max(1, page) - 1) * limit;
  const [surveys, total] = await Promise.all([
    AgentSurvey.find(query)
      .populate('agent', 'name agentId phone')
      .populate('accountVerification.matchedUser', 'name email phone role createdAt')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(Number(limit))
      .lean(),
    AgentSurvey.countDocuments(query)
  ]);

  return { surveys, total, page: Number(page), pages: Math.ceil(total / limit) };
};

/**
 * Décision administrative manuelle d'approbation ou de rejet d'une fiche.
 */
const auditSurveyByAdmin = async ({ surveyId, action, reason }) => {
  const survey = await AgentSurvey.findById(surveyId);
  if (!survey) throw new AppError('Fiche de recensement introuvable.', 404);

  if (action === 'APPROVE') {
    if (survey.accountVerification.verificationStatus !== 'VERIFIED') {
      survey.accountVerification.verificationStatus = 'VERIFIED';
      survey.accountVerification.verifiedAt = new Date();
      survey.commission.status = 'VALIDATED';
      survey.accountVerification.rejectionReason = reason || 'Validé manuellement par la direction.';
      await survey.save();

      await Agent.findByIdAndUpdate(survey.agent, {
        $inc: { totalEarned: survey.commission.amount }
      });
    }
  } else if (action === 'REJECT') {
    const wasVerified = survey.accountVerification.verificationStatus === 'VERIFIED';
    survey.accountVerification.verificationStatus = 'REJECTED';
    survey.commission.status = 'CANCELLED';
    survey.accountVerification.rejectionReason = reason || 'Rejeté par la direction (fraude ou inéligible).';
    await survey.save();

    if (wasVerified) {
      await Agent.findByIdAndUpdate(survey.agent, {
        $inc: { totalEarned: -survey.commission.amount }
      });
    }
  } else {
    throw new AppError("Action non autorisée (doit être 'APPROVE' ou 'REJECT').", 400);
  }

  return survey;
};

module.exports = {
  submitSurvey,
  reverifySurvey,
  getSurveysByAgent,
  getAgentDashboardStats,
  getAdminAudits,
  auditSurveyByAdmin
};

