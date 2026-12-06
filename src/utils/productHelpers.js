// src/utils/productHelpers.js
// HELPERS PRODUITS - Construction de requêtes, éligibilité vendeur et mapping de catégories
// STANDARD: Industriel / Bank Grade

const mongoose = require('mongoose');
const { computeShopOpenState } = require('./shopStatusHelper');

const ACTIVE_SELLER_FILTER = {
  role: 'seller',
  isBanned: { $ne: true },
  isDeleted: { $ne: true }
};

const isSellerMarketplaceEligible = (seller) => {
  if (!seller || typeof seller !== 'object') return false;
  return seller.role === 'seller' && !seller.isBanned && !seller.isDeleted;
};

const getEligibleSellerIds = async (UserModel) => {
  return UserModel.find(ACTIVE_SELLER_FILTER).distinct('_id');
};

const sanitizePublicProductSeller = (productDoc) => {
  if (!productDoc) return productDoc;
  const obj = typeof productDoc.toObject === 'function' ? productDoc.toObject() : { ...productDoc };
  if (obj.seller && typeof obj.seller === 'object') {
    const shopLiveStatus = computeShopOpenState(obj.seller);
    obj.seller = {
      _id: obj.seller._id,
      name: obj.seller.name,
      profilePicture: obj.seller.profilePicture,
      rating: obj.seller.rating,
      shopLiveStatus
    };
  }
  return obj;
};

const buildProductQuery = (queryParams, reqUser, eligibleSellerIds = null) => {
  const { category, seller, search } = queryParams;
  const query = { isActive: true };

  if (category) query.category = category;

  if (seller && mongoose.Types.ObjectId.isValid(seller)) {
    query.seller = seller;
  } else if (Array.isArray(eligibleSellerIds)) {
    const filteredIds = reqUser
      ? eligibleSellerIds.filter((id) => id.toString() !== reqUser._id.toString())
      : eligibleSellerIds;
    query.seller = { $in: filteredIds };
  } else if (reqUser) {
    query.seller = { $ne: reqUser._id };
  }

  if (search) {
    const cleanSearch = search.trim();
    const lowerSearch = cleanSearch.toLowerCase();

    const CATEGORY_MAP = {
      'nourriture': 'Food',
      'food': 'Food',
      'resto': 'Food',
      'restaurant': 'Food',
      'plat': 'Food',
      'repas': 'Food',
      'manger': 'Food',
      'supermarche': 'Supermarket',
      'supermarché': 'Supermarket',
      'epicerie': 'Supermarket',
      'épicerie': 'Supermarket',
      'courses': 'Supermarket',
      'panier': 'Supermarket',
      'cosmetique': 'Cosmetics',
      'cosmétique': 'Cosmetics',
      'beaute': 'Cosmetics',
      'beauté': 'Cosmetics',
      'soins': 'Cosmetics',
      'maquillage': 'Cosmetics',
      'electronique': 'Electronics',
      'électronique': 'Electronics',
      'hightech': 'Electronics',
      'high-tech': 'Electronics',
      'telephone': 'Electronics',
      'téléphone': 'Electronics',
      'pc': 'Electronics',
      'maison': 'Home',
      'deco': 'Home',
      'déco': 'Home',
      'decoration': 'Home',
      'décoration': 'Home',
      'entretien': 'Home'
    };

    const matchedCategory = CATEGORY_MAP[lowerSearch];

    query.$or = [
      { name: { $regex: cleanSearch, $options: 'i' } },
      { description: { $regex: cleanSearch, $options: 'i' } }
    ];

    if (matchedCategory) {
      query.$or.push({ category: matchedCategory });
    }
  }

  return query;
};

module.exports = {
  ACTIVE_SELLER_FILTER,
  isSellerMarketplaceEligible,
  getEligibleSellerIds,
  sanitizePublicProductSeller,
  buildProductQuery
};
