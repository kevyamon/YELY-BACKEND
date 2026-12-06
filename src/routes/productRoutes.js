// src/routes/productRoutes.js
// ROUTES PRODUITS - Catalogue & Gestion Vendeur

const express = require('express');
const productController = require('../controllers/productController');
const { protect, authorize, optionalAuth, requireActiveSubscription } = require('../middleware/authMiddleware');
const { uploadProductImages, validateFileSignature } = require('../middleware/uploadMiddleware');

const router = express.Router();

// Routes publiques
router.get('/', optionalAuth, productController.getAllProducts);
router.get('/my-products', protect, productController.getMyProducts);
router.get('/:id', optionalAuth, productController.getProduct);

// Routes protégées (Vendeurs & Admins)
router.use(protect);
router.use(requireActiveSubscription);

router.post(
  '/', 
  authorize('seller', 'admin'), 
  uploadProductImages,
  validateFileSignature,
  productController.createProduct
);

router.patch(
  '/:id', 
  authorize('seller', 'admin'), 
  uploadProductImages,
  validateFileSignature,
  productController.updateProduct
);

router.patch(
  '/:id/toggle-sold-out', 
  authorize('seller', 'admin'), 
  productController.toggleSoldOut
);

router.delete(
  '/:id', 
  authorize('seller', 'admin'), 
  productController.deleteProduct
);

module.exports = router;
