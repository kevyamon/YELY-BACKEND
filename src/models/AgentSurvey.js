// src/models/AgentSurvey.js
// MODÈLE ENQUÊTE & ENRÔLEMENT TERRAIN - Traçabilité multi-cibles & Audit Anti-Fraude
// CSCSM Level: Bank Grade

const mongoose = require('mongoose');

const agentSurveySchema = new mongoose.Schema({
  agent: { 
    type: mongoose.Schema.Types.ObjectId, 
    ref: 'Agent', 
    required: [true, "L'agent enquêteur est obligatoire"],
    index: true
  },
  targetType: { 
    type: String, 
    enum: {
      values: ['driver', 'seller', 'rider'],
      message: 'Type de cible {VALUE} non autorisé'
    },
    required: [true, 'Le type de cible (chauffeur, commerçant, usager) est obligatoire'],
    index: true
  },
  
  // Réponses aux 5 questions opérationnelles du Guide Maféré
  answers: {
    q1: { type: String, trim: true, default: '' },
    q2: { type: String, trim: true, default: '' },
    q3: { type: String, trim: true, default: '' },
    q4: { type: String, trim: true, default: '' },
    q5: { type: String, trim: true, default: '' }
  },

  // Données de Registre terrain spécifiques
  registry: {
    // Champs communs / Usagers
    fullName: { type: String, trim: true, default: '' },
    neighborhood: { type: String, trim: true, default: '' }, // Quartier
    phone: { type: String, trim: true, default: '' },        // N° WhatsApp ou Appel
    appInstalled: { type: Boolean, default: false },

    // Spécifique Chauffeurs (Flotte)
    vehiclePlate: { type: String, trim: true, default: '' },
    packValidated: { 
      type: String, 
      enum: ['OUI', 'A_RELANCER', 'NON'], 
      default: 'A_RELANCER' 
    },

    // Spécifique Commerçants (Marchands)
    shopName: { type: String, trim: true, default: '' },
    businessSector: { type: String, trim: true, default: '' },
    managerName: { type: String, trim: true, default: '' },
    photoAppointment: {
      scheduled: { type: Boolean, default: false },
      date: { type: String, trim: true, default: '' }
    },
    topProducts: [{ type: String, trim: true }]
  },

  // Vérification de Création Effective de Compte Yély (Anti-Fraude)
  accountVerification: {
    declaredPhone: { type: String, trim: true, index: true, default: '' },
    declaredEmail: { type: String, trim: true, lowercase: true, default: '' },
    isAccountCreated: { type: Boolean, default: false },
    matchedUser: { 
      type: mongoose.Schema.Types.ObjectId, 
      ref: 'User',
      default: null
    },
    verificationStatus: { 
      type: String, 
      enum: ['PENDING', 'VERIFIED', 'REJECTED', 'NO_ACCOUNT'], 
      default: 'PENDING',
      index: true
    },
    verifiedAt: { type: Date, default: null },
    rejectionReason: { type: String, trim: true, default: '' }
  },

  // Commission & Rémunération de l'agent
  commission: {
    amount: { type: Number, default: 0, min: 0 },
    status: { 
      type: String, 
      enum: ['PENDING', 'VALIDATED', 'PAID', 'CANCELLED'], 
      default: 'PENDING',
      index: true 
    },
    paidAt: { type: Date, default: null }
  },

  // Surveillance & Détection d'Anomalies (Anti-Triche)
  fraudDetection: {
    isDuplicate: { type: Boolean, default: false },
    suspicionFlags: [{ type: String }],
    agentIp: { type: String, default: '' }
  }
}, { 
  timestamps: true 
});

// Index composés pour l'audit et l'optimisation des requêtes
agentSurveySchema.index({ agent: 1, createdAt: -1 });
agentSurveySchema.index({ targetType: 1, 'accountVerification.verificationStatus': 1 });
agentSurveySchema.index({ 'accountVerification.declaredPhone': 1, createdAt: -1 });

module.exports = mongoose.model('AgentSurvey', agentSurveySchema);

