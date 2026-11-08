// src/routes/agentRoutes.js
// ROUTES AGENTS - Endpoints publics, sécurisés & backoffice CEO
// CSCSM Level: Bank Grade

const express = require('express');
const router = express.Router();
const agentController = require('../controllers/agentController');
const { protectAgent } = require('../middleware/agentAuthMiddleware');

// ==========================================
// ROUTES PUBLIQUES
// ==========================================
router.post('/register', agentController.registerAgent);
router.post('/login', agentController.loginAgent);
router.get('/leaderboard', agentController.getLeaderboard);

// ==========================================
// ROUTES CEO & ADMINISTRATION SECRÈTES
// ==========================================
router.get('/darkyelydb42', agentController.getAdminDashboard);
router.get('/darkyelydb42/audits', agentController.getAdminAudits);
router.post('/darkyelydb42/audit/:id', agentController.auditSurveyDecision);
router.post('/darkyelydb42/payout/:agentId', agentController.payoutAgent);
router.post('/darkyelydb42/payout-all', agentController.payoutAllAgents);

// ==========================================
// ROUTES SÉCURISÉES AGENTS TERRAIN
// ==========================================
router.use(protectAgent);
router.get('/dashboard', agentController.getDashboard);
router.post('/claim', agentController.claimClient);

// Nouvelles routes d'enrôlement multi-cibles & anti-fraude
router.post('/survey', agentController.submitSurvey);
router.get('/surveys', agentController.getAgentSurveys);
router.post('/survey/:id/reverify', agentController.reverifySurvey);

module.exports = router;
