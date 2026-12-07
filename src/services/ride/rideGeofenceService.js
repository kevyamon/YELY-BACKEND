// src/services/ride/rideGeofenceService.js
// SERVICE METIER - Geofencing et suivi de la progression GPS de la course
// STANDARD: Industriel / Bank Grade

const Ride = require('../../models/Ride');
const notificationService = require('../notificationService');
const { calculateHaversineDistance } = require('./rideHelpers');
const logger = require('../../config/logger');

const checkRideProgressOnLocationUpdate = async () => {
  // Remplacement du geofencing automatique par les codes de confiance (montée & fin de course)
  return;
};

module.exports = {
  checkRideProgressOnLocationUpdate
};
