// src/utils/geoUtils.js
// UTILITAIRE GÉOLOCALISATION - Calculs de distances
// STANDARD: Industriel

/**
 * Calcule la distance entre deux points GPS en utilisant la formule de Haversine.
 * @param {Array} coords1 - [longitude, latitude] du point 1
 * @param {Array} coords2 - [longitude, latitude] du point 2
 * @returns {number} Distance en kilomètres
 */
const calculateDistance = (coords1, coords2) => {
  if (!coords1 || !coords2 || coords1.length !== 2 || coords2.length !== 2) {
    return 0; // Si les coordonnées sont invalides, on retourne 0 (par sécurité)
  }

  const [lon1, lat1] = coords1;
  const [lon2, lat2] = coords2;

  const R = 6371; // Rayon de la Terre en kilomètres
  const dLat = (lat2 - lat1) * (Math.PI / 180);
  const dLon = (lon2 - lon1) * (Math.PI / 180);

  const a = 
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(lat1 * (Math.PI / 180)) * Math.cos(lat2 * (Math.PI / 180)) * 
    Math.sin(dLon / 2) * Math.sin(dLon / 2); 
    
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)); 
  const distance = R * c;

  return distance;
};

const CONSTANTS = require('./constants');

/**
 * Calcule le prix de livraison fixe unique pour Maféré.
 * @returns {number} Prix de livraison fixe en FCFA (300 F par défaut)
 */
const calculateDeliveryPrice = () => {
  const envPrice = parseInt(process.env.DELIVERY_FIXED_PRICE, 10);
  return !isNaN(envPrice) && envPrice > 0 ? envPrice : CONSTANTS.FIXED_DELIVERY_PRICE_MAFERE;
};

module.exports = {
  calculateDistance,
  calculateDeliveryPrice
};
