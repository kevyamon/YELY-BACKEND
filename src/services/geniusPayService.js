// src/services/geniusPayService.js
// SERVICE PASSERELLE GENIUSPAY - Orchestration API & Sécurité Cryptographique
// STANDARD: Industriel / Bank Grade (HMAC-SHA256, Idempotence & Timing-Safe)

const axios = require('axios');
const crypto = require('crypto');
const logger = require('../config/logger');
const AppError = require('../utils/AppError');

class GeniusPayService {
  constructor() {
    this.fallbackUrl = 'https://geniuspay.ci/api/v1/merchant';
  }

  /**
   * Lit dynamiquement la configuration GeniusPay (tolère les espaces résiduels dans .env)
   */
  _getConfig() {
    return {
      baseUrl: (process.env.GENIUSPAY_BASE_URL || 'https://pay.genius.ci/api/v1/merchant').trim().replace(/\/+$/, ''),
      apiKey: (process.env.GENIUSPAY_API_KEY || '').trim(),
      apiSecret: (process.env.GENIUSPAY_API_SECRET || '').trim(),
      webhookSecret: (process.env.GENIUSPAY_WEBHOOK_SECRET || process.env.GENIUSPAY_API_SECRET || '').trim()
    };
  }

  /**
   * Retourne les en-têtes HTTP authentifiés pour GeniusPay
   */
  _getHeaders() {
    const { apiKey, apiSecret } = this._getConfig();
    const headers = {
      'Content-Type': 'application/json',
      'Accept': 'application/json'
    };
    if (apiKey) {
      headers['X-API-Key'] = apiKey;
      headers['Authorization'] = `Bearer ${apiKey}`;
    }
    if (apiSecret) {
      headers['X-API-Secret'] = apiSecret;
    }
    return headers;
  }

  /**
   * Extrait le message d'erreur réel renvoyé par GeniusPay (structure imbriquée error.message ou message)
   */
  _extractErrorMessage(error) {
    const data = error.response?.data;
    if (data?.error?.message) return data.error.message;
    if (typeof data?.error === 'string') return data.error;
    if (data?.message) return data.message;
    if (Array.isArray(data?.errors) && data.errors[0]?.message) return data.errors[0].message;
    return error.message || 'Erreur inconnue de la passerelle';
  }

  /**
   * Initialise une session de paiement sécurisée auprès de GeniusPay
   * @param {Object} params - Données de la commande
   * @returns {Promise<Object>} Données de la session incluant l'URL de paiement
   */
  async createPaymentSession({ amount, reference, customer, description, returnUrl, callbackUrl, metadata = {} }) {
    const { baseUrl, apiKey } = this._getConfig();
    if (!apiKey) {
      logger.error('[GENIUSPAY] Clé API manquante dans la configuration serveur.');
      throw new AppError('Configuration du service de paiement indisponible.', 500);
    }

    const webhookEndpoint = callbackUrl || `${(process.env.BACKEND_URL || 'https://yely-backend-yzw4.onrender.com').trim().replace(/\/+$/, '')}/api/subscriptions/webhook`;

    const payload = {
      amount: Number(amount),
      currency: 'XOF',
      reference: reference,
      description: description || 'Abonnement Yély',
      customer: {
        name: customer?.name || 'Utilisateur Yély',
        email: customer?.email || 'client@yely.ci',
        phone: customer?.phone || ''
      },
      return_url: returnUrl,
      redirect_url: returnUrl,
      success_url: returnUrl,
      cancel_url: returnUrl,
      error_url: returnUrl,
      callback_url: webhookEndpoint,
      notify_url: webhookEndpoint,
      webhook_url: webhookEndpoint,
      metadata: {
        ...metadata,
        platform: metadata?.platform || 'YELY_APP',
        reference: reference,
        timestamp: Date.now()
      }
    };

    try {
      logger.info(`[GENIUSPAY] Initialisation paiement pour ref: ${reference} (${amount} XOF)`);
      
      let response;
      try {
        response = await axios.post(`${baseUrl}/payments`, payload, {
          headers: this._getHeaders(),
          timeout: 15000
        });
      } catch (primaryErr) {
        const primaryStatus = primaryErr.response?.status;
        const shouldFallback = (!primaryStatus || primaryStatus >= 500) && baseUrl !== this.fallbackUrl;
        if (shouldFallback) {
          logger.warn(`[GENIUSPAY] Échec réseau/serveur sur endpoint primaire (${baseUrl}), tentative fallback (${this.fallbackUrl})`);
          response = await axios.post(`${this.fallbackUrl}/payments`, payload, {
            headers: this._getHeaders(),
            timeout: 15000
          });
        } else {
          throw primaryErr;
        }
      }

      const data = response.data?.data || response.data;
      
      // Extraction de l'URL de paiement retournée par GeniusPay
      const paymentUrl = data.payment_url || data.checkout_url || data.url || data.link;

      if (!paymentUrl) {
        logger.error(`[GENIUSPAY_ERROR] URL de paiement absente de la réponse : ${JSON.stringify(response.data)}`);
        throw new AppError('Impossible de générer le lien de paiement.', 502);
      }

      // Extraction universelle de l'identifiant transaction généré par GeniusPay (data.reference, MTX-..., etc.)
      const gatewayTransactionId = data.reference || data.payment_id || data.id || data.transaction_id || data.payment?.reference || data.payment?.id || null;

      logger.info(`[GENIUSPAY] Session OK - Ref Yely: ${reference}, Ref Passerelle: ${gatewayTransactionId || 'Non précisée'}`);

      return {
        paymentUrl,
        reference: reference,
        gatewayTransactionId,
        raw: data
      };
    } catch (error) {
      if (error instanceof AppError) throw error;

      const upstreamStatus = error.response?.status;
      const gatewayCode = error.response?.data?.error?.code || error.response?.data?.code || null;
      const gatewayMsg = this._extractErrorMessage(error);

      logger.error(`[GENIUSPAY_INIT_ERROR] Échec initialisation (${upstreamStatus || 'NETWORK'}${gatewayCode ? ` - ${gatewayCode}` : ''}) : ${gatewayMsg}`, {
        response: error.response?.data
      });

      // Ne jamais propager 401/403 de GeniusPay au client mobile (évite le déclenchement du refresh JWT)
      const httpStatus = !upstreamStatus || upstreamStatus >= 500 || upstreamStatus === 401 || upstreamStatus === 403
        ? 502
        : 400;

      const userMessage = gatewayCode
        ? `Erreur passerelle (${gatewayCode}) : ${gatewayMsg}`
        : (error.response?.data?.error?.message || error.response?.data?.message || 'Erreur lors de l’initialisation de la passerelle de paiement.');

      throw new AppError(userMessage, httpStatus);
    }
  }

  /**
   * Vérifie la signature cryptographique HMAC-SHA256 du Webhook GeniusPay
   * @param {string} signature - Header X-Webhook-Signature
   * @param {string|number} timestamp - Header X-Webhook-Timestamp
   * @param {string|Buffer} rawBody - Corps brut de la requête (Raw Payload)
   * @returns {boolean} Vrai si la signature est 100% authentique
   */
  verifyWebhookSignature(signature, timestamp, rawBody) {
    const { webhookSecret } = this._getConfig();

    if (!webhookSecret || !signature || !timestamp || !rawBody) {
      logger.warn('[GENIUSPAY_WEBHOOK] Données de signature incomplètes pour vérification.');
      return false;
    }

    try {
      const payloadString = typeof rawBody === 'string' ? rawBody : rawBody.toString('utf8');
      const dataToSign = `${timestamp}.${payloadString}`;

      const computedSignature = crypto
        .createHmac('sha256', webhookSecret)
        .update(dataToSign)
        .digest('hex');

      // Comparaison en temps constant (Timing-Safe) contre les attaques de timing
      const signatureBuffer = Buffer.from(signature, 'hex');
      const computedBuffer = Buffer.from(computedSignature, 'hex');

      if (signatureBuffer.length !== computedBuffer.length) {
        return false;
      }

      return crypto.timingSafeEqual(signatureBuffer, computedBuffer);
    } catch (err) {
      logger.error(`[GENIUSPAY_VERIFY_ERROR] Erreur vérification signature : ${err.message}`);
      return false;
    }
  }

  /**
   * Vérifie le statut réel d'une transaction auprès de GeniusPay
   * @param {string} referenceOrId - Référence Yély ou ID transaction GeniusPay
   */
  async checkPaymentStatus(referenceOrId) {
    if (!referenceOrId) return null;

    const { baseUrl } = this._getConfig();
    const urlsToTry = [...new Set([
      `${baseUrl}/payments/${referenceOrId}`,
      `${this.fallbackUrl}/payments/${referenceOrId}`
    ])];

    for (const url of urlsToTry) {
      try {
        const response = await axios.get(url, {
          headers: this._getHeaders(),
          timeout: 10000
        });
        const resData = response.data?.data || response.data;
        if (resData) return resData;
      } catch (error) {
        // Continue vers la prochaine URL si 404
        if (error.response?.status !== 404) {
          logger.warn(`[GENIUSPAY_CHECK_WARN] Échec interrogation statut (${url}): ${error.message}`);
        }
      }
    }

    return null;
  }
}

module.exports = new GeniusPayService();
