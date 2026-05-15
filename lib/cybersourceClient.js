'use strict';

const cybersourceRestApi = require('cybersource-rest-client');
const configuration = require('../Data/Configuration');

function createApiClient() {
  const configObject = new configuration();
  const apiClient = new cybersourceRestApi.ApiClient();
  apiClient.setConfiguration(configObject);
  return apiClient;
}

function callCybersourceApi({
  path: apiPath,
  method,
  body,
  accepts,
  contentTypes,
  returnType,
  pathParams,
}) {
  return new Promise((resolve, reject) => {
    try {
      const apiClient = createApiClient();
      apiClient.callApi(
        apiPath,
        method,
        pathParams || {},
        {},
        {},
        {},
        body,
        [],
        contentTypes || ['application/json;charset=utf-8'],
        accepts || ['application/json'],
        returnType || 'String',
        false,
        (error, data, response) => {
          if (error) {
            reject({ error, response });
            return;
          }
          resolve({ data, response });
        },
      );
    } catch (error) {
      reject({ error, response: null });
    }
  });
}

function parseCybersourceJson(data) {
  if (data === null || data === undefined) return {};
  if (typeof data === 'string') {
    const trimmed = data.trim();
    if (!trimmed) return {};
    try {
      return JSON.parse(trimmed);
    } catch {
      return { raw: data };
    }
  }
  return data;
}

function parseResponseBody(response) {
  const body = response?.text ?? response?.body;
  if (!body) return {};
  if (typeof body === 'object') return body;
  return parseCybersourceJson(body);
}

function createPaymentsApi() {
  const configObject = new configuration();
  return new cybersourceRestApi.PaymentsApi(configObject, createApiClient());
}

/**
 * Process payment via PaymentsApi (hal+json accept header).
 */
function createPayment(paymentBody) {
  return new Promise((resolve, reject) => {
    const paymentsApi = createPaymentsApi();
    paymentsApi.createPayment(paymentBody, (error, data, response) => {
      if (error) {
        reject({ error, response });
        return;
      }
      resolve({ data: parseCybersourceJson(data), response });
    });
  });
}

/**
 * GET /tms/v1/instrumentidentifiers/{id}
 */
function getInstrumentIdentifier(instrumentIdentifierId) {
  return callCybersourceApi({
    path: '/tms/v1/instrumentidentifiers/{instrumentIdentifierId}',
    method: 'GET',
    pathParams: { instrumentIdentifierId },
    body: null,
    accepts: ['application/json'],
    returnType: 'String',
  }).then(({ data, response }) => ({
    data: parseCybersourceJson(data),
    response,
  }));
}

/**
 * GET /tms/v1/paymentinstruments/{id} — expiry is stored on PI, not instrument identifier.
 */
function getPaymentInstrument(paymentInstrumentId) {
  return callCybersourceApi({
    path: '/tms/v1/paymentinstruments/{paymentInstrumentId}',
    method: 'GET',
    pathParams: { paymentInstrumentId },
    body: null,
    accepts: ['application/json'],
    returnType: 'String',
  }).then(({ data, response }) => ({
    data: parseCybersourceJson(data),
    response,
  }));
}

function buildPaymentInformation(card) {
  const instrumentIdentifierId =
    card.instrumentIdentifierId || card.instrumentIdentifierToken;
  const paymentInformation = {};

  if (card.paymentInstrumentId) {
    paymentInformation.paymentInstrument = { id: card.paymentInstrumentId };
  } else if (instrumentIdentifierId) {
    paymentInformation.instrumentIdentifier = { id: instrumentIdentifierId };
  }

  if (card.expMonth && card.expYear) {
    paymentInformation.card = {
      expirationMonth: String(card.expMonth).padStart(2, '0'),
      expirationYear: String(card.expYear).length === 2 ? `20${card.expYear}` : String(card.expYear),
    };
  }

  return paymentInformation;
}

/** Doc-minimal CIT auth + capture (first server-side charge after enroll). */
function buildCitPaymentBody({ card, totalAmount, currency, clientReferenceCode }) {
  return {
    clientReferenceInformation: { code: clientReferenceCode },
    processingInformation: { capture: true },
    paymentInformation: buildPaymentInformation(card),
    orderInformation: {
      amountDetails: {
        totalAmount: String(totalAmount),
        currency: currency || 'USD',
      },
    },
  };
}

/** MIT auth + capture for repeat off-session charges. */
function buildMitPaymentBody({ card, totalAmount, currency, clientReferenceCode }) {
  return {
    clientReferenceInformation: { code: clientReferenceCode },
    processingInformation: {
      capture: true,
      commerceIndicator: 'internet',
      authorizationOptions: {
        initiator: {
          credentialStoredOnFile: true,
          merchantInitiatedTransaction: { reason: '1' },
        },
      },
    },
    paymentInformation: buildPaymentInformation(card),
    orderInformation: {
      amountDetails: {
        totalAmount: String(totalAmount),
        currency: currency || 'USD',
      },
    },
  };
}

module.exports = {
  callCybersourceApi,
  createPayment,
  getInstrumentIdentifier,
  getPaymentInstrument,
  parseCybersourceJson,
  parseResponseBody,
  buildCitPaymentBody,
  buildMitPaymentBody,
  buildPaymentInformation,
};
