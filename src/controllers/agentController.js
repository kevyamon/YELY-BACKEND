// src/controllers/agentController.js
// CONTRÔLEUR AGENTS - Enrôlement multi-cibles, audit anti-fraude & rémunération
// CSCSM Level: Bank Grade

const Agent = require('../models/Agent');
const Claim = require('../models/Claim');
const User = require('../models/User');
const surveyService = require('../services/surveyService');
const AppError = require('../utils/AppError');
const { successResponse } = require('../utils/responseHandler');
const { generateAccessToken } = require('../utils/tokenService');

const REWARD_RIDER = 250;
const REWARD_DRIVER = 500;
const MAX_HOURS_DELAY = 24;

/**
 * Vérifie le mot de passe maître de l'administration CEO.
 */
const verifyAdminPassword = (req) => {
  const masterPassword = req.headers['x-admin-password'];
  const envPassword = process.env.ADMIN_BACKOFFICE_PWD;
  if (!envPassword) throw new AppError('ADMIN_BACKOFFICE_PWD manquant.', 500);
  if (masterPassword !== envPassword) throw new AppError('Accès refusé.', 403);
};

const registerAgent = async (req, res, next) => {
  try {
    const { name, phone } = req.body;
    if (!name || !phone) throw new AppError('Nom et téléphone requis.', 400);
    const cleanPhone = phone.replace(/[\s-]/g, '');
    const existing = await Agent.findOne({ phone: cleanPhone });
    if (existing) throw new AppError('Ce numéro est déjà enregistré comme agent.', 409);
    const agentId = `YELY-${Math.floor(1000 + Math.random() * 9000)}`;
    const agent = await Agent.create({ name, phone: cleanPhone, agentId });
    return successResponse(res, { agentId: agent.agentId }, 'Compte agent créé avec succès.', 201);
  } catch (error) {
    next(error);
  }
};

const loginAgent = async (req, res, next) => {
  try {
    const { agentId, phone } = req.body;
    if (!agentId || !phone) throw new AppError('Identifiant et téléphone requis.', 400);
    const cleanPhone = phone.replace(/[\s-]/g, '');
    const agent = await Agent.findOne({ agentId: agentId.toUpperCase(), phone: cleanPhone });
    if (!agent) throw new AppError('Identifiants incorrects.', 401);
    if (!agent.isActive) throw new AppError('Ce compte agent est désactivé.', 403);
    const accessToken = generateAccessToken(agent._id.toString(), 'agent');
    return successResponse(res, { agent, accessToken }, 'Connexion réussie.');
  } catch (error) {
    next(error);
  }
};

/**
 * NOUVEAU : Soumission d'une enquête terrain (Chauffeur, Commerçant, Passager)
 * avec vérification de création de compte et anti-fraude immédiat.
 */
const submitSurvey = async (req, res, next) => {
  try {
    const result = await surveyService.submitSurvey({
      agentId: req.agent._id,
      agentIp: req.ip,
      surveyData: req.body
    });
    return successResponse(res, result, 'Fiche de recensement enregistrée avec succès.', 201);
  } catch (error) {
    next(error);
  }
};

/**
 * NOUVEAU : Réconciliation / nouvelle tentative de validation d'un compte
 */
const reverifySurvey = async (req, res, next) => {
  try {
    const { id } = req.params;
    const result = await surveyService.reverifySurvey({
      surveyId: id,
      agentId: req.agent._id
    });
    return successResponse(res, result, result.message);
  } catch (error) {
    next(error);
  }
};

/**
 * NOUVEAU : Liste des recensements de l'agent connecté
 */
const getAgentSurveys = async (req, res, next) => {
  try {
    const result = await surveyService.getSurveysByAgent({
      agentId: req.agent._id,
      ...req.query
    });
    return successResponse(res, result, 'Recensements récupérés.');
  } catch (error) {
    next(error);
  }
};

/**
 * Tableau de bord enrichi de l'agent (KPIs et récentes fiches)
 */
const getDashboard = async (req, res, next) => {
  try {
    const statsData = await surveyService.getAgentDashboardStats(req.agent._id);
    const recentClaims = await Claim.find({ agent: req.agent._id }).sort({ createdAt: -1 }).limit(10);
    return successResponse(res, { ...statsData, recentClaims }, 'Tableau de bord récupéré.');
  } catch (error) {
    next(error);
  }
};

/**
 * Rétro-compatibilité : Ancien parrainage rapide par numéro
 */
const claimClient = async (req, res, next) => {
  try {
    const { clientPhone } = req.body;
    if (!clientPhone) throw new AppError('Numéro du client requis.', 400);

    const cleanClientPhone = String(clientPhone).replace(/[\s-]/g, '');
    let searchArray = [cleanClientPhone];
    if (cleanClientPhone.length === 10 && cleanClientPhone.startsWith('0')) {
      searchArray.push(cleanClientPhone.substring(1));
    } else if (cleanClientPhone.length === 9) {
      searchArray.push('0' + cleanClientPhone);
    }

    const client = await User.findOne({ phone: { $in: searchArray } });
    if (!client) throw new AppError("Ce numéro n'est pas encore inscrit sur Yély.", 404);

    if (client.isClaimed) {
      throw new AppError('Ce client a déjà été parrainé.', 409);
    }

    const hoursSinceCreation = (Date.now() - client.createdAt.getTime()) / (1000 * 60 * 60);
    if (hoursSinceCreation > MAX_HOURS_DELAY) {
      throw new AppError('Ce compte a été créé il y a plus de 24h.', 400);
    }

    const amount = client.role === 'driver' ? REWARD_DRIVER : REWARD_RIDER;

    await Claim.create({
      agent: req.agent._id,
      clientPhone: client.phone,
      clientUser: client._id,
      clientRole: client.role,
      amount
    });

    client.isClaimed = true;
    await client.save();

    const updatedAgent = await Agent.findByIdAndUpdate(
      req.agent._id,
      { $inc: { totalEarned: amount } },
      { new: true }
    );

    return successResponse(res, { amountAdded: amount, newTotal: updatedAgent.totalEarned }, 'Prime validée !');
  } catch (error) {
    next(error);
  }
};

const getLeaderboard = async (req, res, next) => {
  try {
    const topAgents = await Agent.find({ isActive: true })
      .sort({ totalEarned: -1 })
      .limit(10)
      .select('name agentId totalEarned');
    return successResponse(res, { leaderboard: topAgents }, 'Classement récupéré.');
  } catch (error) {
    next(error);
  }
};

/**
 * Backoffice CEO enrichi avec statistiques multi-cibles
 */
const getAdminDashboard = async (req, res, next) => {
  try {
    verifyAdminPassword(req);
    const agents = await Agent.find().sort({ totalEarned: -1 });
    const totalDistributed = agents.reduce((sum, agent) => sum + agent.totalEarned, 0);

    const auditsData = await surveyService.getAdminAudits({ page: 1, limit: 15 });

    return successResponse(res, { 
      agents, 
      totalDistributed,
      recentAudits: auditsData.surveys,
      totalSurveys: auditsData.total
    }, 'Backoffice chargé.');
  } catch (error) {
    next(error);
  }
};

/**
 * NOUVEAU : Récupération paginée de toutes les enquêtes pour audit administrateur
 */
const getAdminAudits = async (req, res, next) => {
  try {
    verifyAdminPassword(req);
    const audits = await surveyService.getAdminAudits(req.query);
    return successResponse(res, audits, "Enquêtes d'audit récupérées.");
  } catch (error) {
    next(error);
  }
};

/**
 * NOUVEAU : Arbitrage direct de la direction (Valider / Rejeter une fiche)
 */
const auditSurveyDecision = async (req, res, next) => {
  try {
    verifyAdminPassword(req);
    const { id } = req.params;
    const { action, reason } = req.body;
    const survey = await surveyService.auditSurveyByAdmin({ surveyId: id, action, reason });
    return successResponse(res, survey, 'Décision administrative enregistrée avec succès.');
  } catch (error) {
    next(error);
  }
};

const payoutAgent = async (req, res, next) => {
  try {
    verifyAdminPassword(req);
    const { agentId } = req.params;
    const agent = await Agent.findByIdAndUpdate(agentId, { totalEarned: 0 }, { new: true });
    if (!agent) throw new AppError('Agent introuvable.', 404);
    return successResponse(res, null, `Le compte de ${agent.name} a été soldé.`);
  } catch (error) {
    next(error);
  }
};

const payoutAllAgents = async (req, res, next) => {
  try {
    verifyAdminPassword(req);
    await Agent.updateMany({}, { totalEarned: 0 });
    return successResponse(res, null, 'Tous les comptes ont été remis à zéro.');
  } catch (error) {
    next(error);
  }
};

module.exports = {
  registerAgent,
  loginAgent,
  submitSurvey,
  reverifySurvey,
  getAgentSurveys,
  getDashboard,
  claimClient,
  getLeaderboard,
  getAdminDashboard,
  getAdminAudits,
  auditSurveyDecision,
  payoutAgent,
  payoutAllAgents
};
