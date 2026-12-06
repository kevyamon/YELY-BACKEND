// src/models/Ledger.js
// MODÈLE LEDGER - Ardoise de Dettes & Réconciliation Cash
// STANDARD: Audit Trail (Intégrité Financière)

const mongoose = require('mongoose');

const ledgerSchema = new mongoose.Schema({
  driver: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
    index: true
  },
  seller: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
    index: true
  },
  order: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Order',
    required: true
  },
  amount: {
    type: Number,
    required: true,
    comment: 'Montant des produits collecté par le livreur pour le vendeur'
  },
  status: {
    type: String,
    enum: ['pending', 'cleared'],
    default: 'pending',
    index: true,
    comment: 'pending: dette active; cleared: vendeur a confirmé réception du cash'
  },
  clearedAt: {
    type: Date,
    default: null
  },

  // Code de confirmation de reversement (4 chiffres, donné par le vendeur au livreur)
  settlementCode: {
    type: String,
    default: null
  },
  clearedBy: {
    type: String,
    enum: ['driver_code', 'seller_manual', 'admin'],
    default: null
  },
  
  // Note pour la réconciliation
  note: String
}, {
  timestamps: true
});

// Index composite pour retrouver rapidement les dettes entre un livreur et un vendeur spécifique
ledgerSchema.index({ driver: 1, seller: 1, status: 1 });

// INDEX TTL PARTIEL : Suppression automatique des dettes réglées après 60 jours (5184000 secondes) pour préserver le stockage de 500Mo
ledgerSchema.index(
  { updatedAt: 1 },
  { 
    expireAfterSeconds: 5184000, 
    partialFilterExpression: { status: 'cleared' },
    name: "resolved_ledger_ttl"
  }
);

const Ledger = mongoose.models.Ledger || mongoose.model('Ledger', ledgerSchema);

module.exports = Ledger;
