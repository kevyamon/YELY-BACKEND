// src/models/Order.js
// MODÈLE COMMANDE - Flux E-commerce & Logistique
// STANDARD: Bank Grade (Traçabilité Totale)

const mongoose = require('mongoose');

const orderSchema = new mongoose.Schema({
  customer: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true
  },
  seller: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true
  },
  driver: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    default: null
  },
  
  items: [{
    product: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Product',
      required: true
    },
    name: String,
    quantity: { type: Number, required: true, min: 1 },
    price: { type: Number, required: true }
  }],

  // Financier
  itemsPrice: { type: Number, required: true, default: 0 },
  deliveryPrice: { type: Number, required: true, default: 0 },
  totalPrice: { 
    type: Number, 
    required: true, 
    default: 0,
    comment: 'Fusion itemsPrice + deliveryPrice pour affichage client unique'
  },
  
  paymentMethod: {
    type: String,
    default: 'Cash',
    enum: ['Cash']
  },

  // Logistique
  shippingAddress: {
    address: { type: String, required: true },
    coordinates: {
      type: [Number], // [lng, lat]
      required: true,
      index: '2dsphere'
    }
  },

  status: {
    type: String,
    enum: [
      'pending',      // Client a commandé
      'confirmed',    // Vendeur a validé
      'searching',    // En recherche de livreur (dispatch)
      'searching_delivery_retry', // Recherche temporairement suspendue, en attente de relance
      'picked_up',    // Livreur a récupéré le colis
      'arrived',      // Livreur est proche du client (Geofencing)
      'delivered',    // Colis livré, cash encaissé
      'cancelled',    // Annulée par l'un des acteurs
      'cancelled_no_driver', // Annulée automatiquement : aucun livreur disponible
      'rejected'      // Vendeur a refusé (rupture etc)
    ],
    default: 'pending'
  },

  // Timeline & Tracabilité
  history: [{
    status: String,
    timestamp: { type: Date, default: Date.now },
    comment: String
  }],

  confirmedAt: Date,
  pickedUpAt: Date,
  deliveredAt: Date,
  cancelledAt: Date,

  // Codes de confiance (4 chiffres, spécifiques à chaque commande)
  pickupCode: { type: String, default: null },
  deliveryCode: { type: String, default: null },
  settlementCode: { type: String, default: null },
  pickupVerifiedAt: { type: Date, default: null },
  deliveryVerifiedAt: { type: Date, default: null },
  codesGeneratedAt: { type: Date, default: Date.now },
  cashCollectedByDriver: { type: Boolean, default: false },
  settlementStatus: {
    type: String,
    enum: ['none', 'pending', 'cleared'],
    default: 'none'
  },
  settledAt: { type: Date, default: null },

  // Relance Dispatch
  deliveryRetryCount: {
    type: Number,
    default: 0
  },

  deliveryRideId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Ride',
    default: null
  },

  // Lien avec la course VTC (pour réutiliser le dispatch/tracking)
  rideId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Ride',
    default: null
  }
}, {
  timestamps: true
});

orderSchema.index({ status: 1, customer: 1 });
orderSchema.index({ status: 1, seller: 1 });
orderSchema.index({ status: 1, driver: 1 });

// INDEX TTL PARTIEL : Suppression automatique des commandes annulees ou rejetees apres 30 jours (2592000 secondes)
orderSchema.index(
  { createdAt: 1 },
  { 
    expireAfterSeconds: 2592000, 
    partialFilterExpression: { status: { $in: ['cancelled', 'cancelled_no_driver', 'rejected'] } } 
  }
);

// INDEX TTL PARTIEL : Suppression automatique des commandes livrees apres 30 jours (2592000 secondes) pour preserver l'espace disque MongoDB
orderSchema.index(
  { deliveredAt: 1 },
  { 
    expireAfterSeconds: 2592000, 
    partialFilterExpression: { status: 'delivered' } 
  }
);

const Order = mongoose.models.Order || mongoose.model('Order', orderSchema);

module.exports = Order;
