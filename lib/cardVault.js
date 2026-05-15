'use strict';

const fs = require('fs');
const path = require('path');

const CARDS_FILE_PATH = path.join(__dirname, '../Data/cards.json');
const PAYMENTS_FILE_PATH = path.join(__dirname, '../Data/payments.json');

const CARD_TYPE_LABELS = {
  '001': 'VISA',
  '002': 'MASTERCARD',
  '003': 'AMEX',
  '004': 'DISCOVER',
  '005': 'DINERS',
  '007': 'JCB',
};

const MASKED_LAST4_PATTERN = /^[*xX]+$/;

function getByPath(obj, pathExpression) {
  return pathExpression.split('.').reduce((acc, key) => {
    if (acc && Object.prototype.hasOwnProperty.call(acc, key)) {
      return acc[key];
    }
    return undefined;
  }, obj);
}

function pickFirstValue(obj, pathList) {
  for (const pathKey of pathList) {
    const value = getByPath(obj, pathKey);
    if (value !== undefined && value !== null && String(value).trim() !== '') {
      return { path: pathKey, value: String(value).trim() };
    }
  }
  return { path: null, value: null };
}

/**
 * Unified Checkout complete-response JWTs often nest payload under `details`.
 */
function normalizeCompleteJwtPayload(decoded) {
  if (!decoded || typeof decoded !== 'object') {
    return {};
  }
  const details =
    decoded.details && typeof decoded.details === 'object' ? decoded.details : {};
  return { ...decoded, ...details };
}

function mapCardBrandCode(code) {
  if (!code) return null;
  const normalized = String(code).trim();
  if (CARD_TYPE_LABELS[normalized]) {
    return CARD_TYPE_LABELS[normalized];
  }
  if (/^[a-zA-Z]+$/.test(normalized) && normalized.length > 2) {
    return normalized.toUpperCase();
  }
  return normalized;
}

/**
 * Returns true when value is masked (****, XXXX1111-only-X, etc.) — not a real last4.
 */
function isMaskedLast4(value) {
  if (!value) return true;
  const s = String(value).trim();
  if (s.length !== 4) return MASKED_LAST4_PATTERN.test(s);
  if (MASKED_LAST4_PATTERN.test(s)) return true;
  if (/^[xX*]{4}$/.test(s)) return true;
  return false;
}

/**
 * Parse last4 from masked PAN strings like XXXXXXXXXXXX1111.
 */
function parseLast4FromMaskedNumber(number) {
  if (!number) return null;
  const digits = String(number).replace(/\D/g, '');
  if (digits.length >= 4) {
    return digits.slice(-4);
  }
  return null;
}

function resolveLast4(data) {
  const suffixCandidate = pickFirstValue(data, [
    'paymentInformation.card.suffix',
    'paymentInformation.tokenizedCard.suffix',
    'tokenInformation.card.suffix',
    'card.suffix',
    'paymentInformation.card.numberLast4',
    'paymentInformation.card.last4',
    'card.numberLast4',
    'card.last4',
  ]);

  if (suffixCandidate.value && !isMaskedLast4(suffixCandidate.value)) {
    return { path: suffixCandidate.path, value: suffixCandidate.value };
  }

  const numberCandidate = pickFirstValue(data, [
    'paymentInformation.card.number',
    'paymentInformation.tokenizedCard.number',
    'tokenInformation.card.number',
    'card.number',
  ]);

  const fromNumber = parseLast4FromMaskedNumber(numberCandidate.value);
  if (fromNumber) {
    return { path: numberCandidate.path, value: fromNumber };
  }

  return { path: null, value: null };
}

function extractCardMetadata(decodedJwt) {
  const data = normalizeCompleteJwtPayload(decodedJwt);

  const instrumentIdCandidate = pickFirstValue(data, [
    'tokenInformation.instrumentIdentifier.id',
    'paymentInformation.instrumentIdentifier.id',
    'instrumentIdentifier.id',
    'metadata.instrumentIdentifierId',
  ]);

  const paymentInstrumentCandidate = pickFirstValue(data, [
    'tokenInformation.paymentInstrument.id',
    'paymentInformation.paymentInstrument.id',
    'paymentInstrument.id',
  ]);

  const brandCandidate = pickFirstValue(data, [
    'paymentInformation.card.brand',
    'paymentInformation.card.type',
    'paymentInformation.tokenizedCard.type',
    'tokenInformation.card.type',
    'paymentAccountInformation.card.type',
    'card.brand',
    'card.type',
  ]);

  const last4Candidate = resolveLast4(data);

  const expMonthCandidate = pickFirstValue(data, [
    'paymentInformation.card.expirationMonth',
    'paymentInformation.tokenizedCard.expirationMonth',
    'tokenInformation.card.expirationMonth',
    'card.expirationMonth',
    'card.expMonth',
  ]);

  const expYearCandidate = pickFirstValue(data, [
    'paymentInformation.card.expirationYear',
    'paymentInformation.tokenizedCard.expirationYear',
    'tokenInformation.card.expirationYear',
    'card.expirationYear',
    'card.expYear',
  ]);

  const instrumentIdentifierId = instrumentIdCandidate.value;
  const brand = mapCardBrandCode(brandCandidate.value);

  return {
    instrumentIdentifierId,
    instrumentIdentifierToken: instrumentIdentifierId,
    paymentInstrumentId: paymentInstrumentCandidate.value,
    brand: brand || 'UNKNOWN',
    last4: last4Candidate.value || null,
    expMonth: expMonthCandidate.value || null,
    expYear: expYearCandidate.value || null,
    instrumentIdentifierSource: instrumentIdCandidate.path,
    candidates: {
      instrumentIdentifierId: instrumentIdCandidate,
      paymentInstrumentId: paymentInstrumentCandidate,
      brand: brandCandidate,
      last4: last4Candidate,
      expMonth: expMonthCandidate,
      expYear: expYearCandidate,
    },
  };
}

/**
 * Merge TMS instrument-identifier fields into extracted/saved card metadata.
 */
function mergeTmsInstrumentIdentifier(extracted, tmsPayload) {
  if (!tmsPayload || typeof tmsPayload !== 'object') {
    return extracted;
  }
  const card = tmsPayload.card || {};
  const merged = { ...extracted };

  const suffix = card.suffix ? String(card.suffix).trim() : null;
  if (suffix && !isMaskedLast4(suffix)) {
    merged.last4 = suffix;
  } else {
    const fromNumber = parseLast4FromMaskedNumber(card.number);
    if (fromNumber) merged.last4 = fromNumber;
  }

  if (card.expirationMonth) merged.expMonth = String(card.expirationMonth).trim();
  if (card.expirationYear) merged.expYear = String(card.expirationYear).trim();

  if (tmsPayload.state) merged.tmsState = tmsPayload.state;

  return merged;
}

function ensureJsonFile(filePath) {
  if (!fs.existsSync(filePath)) {
    fs.writeFileSync(filePath, '[]', 'utf8');
  }
}

function readJsonArray(filePath) {
  ensureJsonFile(filePath);
  const raw = fs.readFileSync(filePath, 'utf8').trim();
  if (!raw) return [];
  const parsed = JSON.parse(raw);
  return Array.isArray(parsed) ? parsed : [];
}

function writeJsonArray(filePath, records) {
  fs.writeFileSync(filePath, JSON.stringify(records, null, 2), 'utf8');
}

function readCards() {
  return readJsonArray(CARDS_FILE_PATH);
}

function writeCards(cards) {
  writeJsonArray(CARDS_FILE_PATH, cards);
}

function findCardById(cardId) {
  return readCards().find((c) => c.id === cardId) || null;
}

function updateCardById(cardId, patch) {
  const cards = readCards();
  const index = cards.findIndex((c) => c.id === cardId);
  if (index < 0) return null;
  cards[index] = { ...cards[index], ...patch };
  writeCards(cards);
  return cards[index];
}

function createLocalCardId() {
  return `card_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

function appendPayment(record) {
  const payments = readJsonArray(PAYMENTS_FILE_PATH);
  payments.push(record);
  writeJsonArray(PAYMENTS_FILE_PATH, payments);
  return record;
}

function buildCardRecordFromExtracted(extracted) {
  return {
    instrumentIdentifierId: extracted.instrumentIdentifierId,
    instrumentIdentifierToken: extracted.instrumentIdentifierId,
    paymentInstrumentId: extracted.paymentInstrumentId || null,
    brand: extracted.brand || 'UNKNOWN',
    last4: extracted.last4 || null,
    expMonth: extracted.expMonth || null,
    expYear: extracted.expYear || null,
    tmsState: extracted.tmsState || null,
  };
}

module.exports = {
  CARDS_FILE_PATH,
  PAYMENTS_FILE_PATH,
  normalizeCompleteJwtPayload,
  extractCardMetadata,
  mergeTmsInstrumentIdentifier,
  mapCardBrandCode,
  isMaskedLast4,
  parseLast4FromMaskedNumber,
  readCards,
  writeCards,
  findCardById,
  updateCardById,
  createLocalCardId,
  appendPayment,
  buildCardRecordFromExtracted,
};
