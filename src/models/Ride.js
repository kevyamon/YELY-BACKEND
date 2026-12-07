// src/models/Ride.js
// MODELE COURSE - Flux Gamifie & Securite Anti-Blocage
// CSCSM Level: Bank Grade

const mongoose = require('mongoose');

const rideSchema = new mongoose.Schema({
  rider: { 
    type: mongoose.Schema.Types.ObjectId, 
    ref: 'User', 
    required: true 
  },
  driver: { 
    type: mongoose.Schema.Types.ObjectId, 
    ref: 'User' 
  },

  type: {
    type: String,
    enum: ['RIDE', 'DELIVERY'],
    default: 'RIDE',
    index: true
  },

  orderId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Order',
    default: null
  },
  
  // Geolocalisation : Format GeoJSON strict exige pour le bon dispatch
  origin: {
    address: { type: String, required: true },
    coordinates: { type: [Number], required: true, index: '2dsphere' } 
  },
  destination: {
    address: { type: String, required: true },
    coordinates: { type: [Number], required: true, index: '2dsphere' } 
  },

  // Historique conservant le type de vehicule pour la facturation ou les statistiques
  forfait: { 
    type: String, 
    enum: ['ECHO', 'ECO', 'STANDARD', 'PREMIUM', 'VIP'], 
    default: 'STANDARD' 
  },

  // Capacite de transport (1 par defaut, 6 maximum)
  passengersCount: { 
    type: Number, 
    required: true, 
    default: 1, 
    min: [1, 'Il faut au moins 1 passager'], 
    max: [6, 'Maximum 6 passagers autorises'] 
  },

  // Tarification et distance
  distance: { type: Number, required: true }, 
  
  // Options de tarification pre-calculees par le moteur de prix
  priceOptions: [{
    label: { type: String, enum: ['ECO', 'ECHO', 'STANDARD', 'PREMIUM', 'VIP'] },
    amount: { type: Number },
    description: { type: String }
  }],

  proposedPrice: { type: Number }, 
  
  price: { type: Number }, 

  status: {
    type: String,
    enum: [
      'searching',
      'negotiating',
      'accepted',
      'arrived',
      'in_progress',
      'completed',
      'cancelled'
    ],
    default: 'searching'
  },

  collectionPoints: [{
    seller: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    address: { type: String },
    coordinates: { type: [Number] },
    isCollected: { type: Boolean, default: false }
  }],

  rejectedDrivers: [{ type: mongoose.Schema.Types.ObjectId, ref: 'User' }],
  notifiedDrivers: [{ type: mongoose.Schema.Types.ObjectId, ref: 'User' }],
  currentSearchRadius: { type: Number, default: 1000 },

  // Securite : Nettoyage automatique des sessions de negociation orphelines
  negotiationStartedAt: { type: Date },

  // Codes de confiance trajet (4 chiffres, supprimes des utilisation ou apres 24h)
  pickupCode: { type: String, default: undefined },
  completionCode: { type: String, default: undefined },
  codesGeneratedAt: { type: Date, default: undefined },

  // Tracabilite des etapes de la course
  createdAt: { type: Date, default: Date.now },
  acceptedAt: { type: Date },
  arrivedAt: { type: Date },
  startedAt: { type: Date },
  completedAt: { type: Date },
  
  cancellationReason: { type: String },
  rejectionReason: { type: String },

  // Masquage Historique Individuel (Soft Delete)
  hiddenForRider: { type: Boolean, default: false },
  hiddenForDriver: { type: Boolean, default: false },

  // Archivage Global Administrateur
  isArchivedByAdmin: { type: Boolean, default: false }
});

// Index de performance simples
rideSchema.index({ status: 1 });
rideSchema.index({ driver: 1 });

// Index de performance composite pour la verification d'unicite des courses actives
rideSchema.index({ rider: 1, status: 1 });

// INDEX TTL PARTIEL : Suppression automatique des courses abandonnees/annulees apres 30 jours (2592000 secondes)
rideSchema.index(
  { createdAt: 1 },
  { 
    expireAfterSeconds: 2592000, 
    partialFilterExpression: { status: { $in: ['searching', 'negotiating', 'cancelled'] } } 
  }
);

// INDEX TTL COMPLET : Suppression automatique de toutes les courses (complétées ou autres) après 1 an (31536000 secondes) pour préserver le stockage MongoDB de 500Mo
rideSchema.index(
  { createdAt: 1 },
  {
    expireAfterSeconds: 31536000,
    name: "general_ride_ttl"
  }
);

module.exports = mongoose.model('Ride', rideSchema);