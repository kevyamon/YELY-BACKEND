// src/routes/ledgerRoutes.js
// ROUTES LEDGER - Réconciliation Cash par Code
const express = require('express');
const ledgerController = require('../controllers/ledgerController');
const { protect, authorize } = require('../middleware/authMiddleware');

const router = express.Router();

router.use(protect);

// Consulter son ardoise (Livreur, Chauffeur ou Vendeur)
router.get('/', authorize('driver', 'courier', 'seller', 'admin', 'superadmin'), ledgerController.getMyLedger);

// Statistiques pour le dashboard vendeur ou livreur
router.get('/stats', authorize('driver', 'courier', 'seller', 'admin', 'superadmin'), ledgerController.getLedgerStats);

// Règlement par le livreur avec le code vendeur à 4 chiffres
router.patch('/:id/settle', authorize('driver', 'courier', 'admin', 'superadmin'), ledgerController.settleLedgerWithCode);

// Action de régularisation manuelle de secours (Vendeur / Admin)
router.patch('/:id/clear', authorize('seller', 'admin', 'superadmin'), ledgerController.clearLedgerEntry);

module.exports = router;
