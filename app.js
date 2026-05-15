const createError = require('http-errors');
const express = require('express');
const path = require('path');
const cookieParser = require('cookie-parser');
const logger = require('morgan');
const fs = require('fs');

require('dotenv').config();

const indexRouter = require('./routes/index');
const usersRouter = require('./routes/users');

const {
  callCybersourceApi,
  createPayment,
  getInstrumentIdentifier,
  parseCybersourceJson,
  parseResponseBody,
  buildCitPaymentBody,
  buildMitPaymentBody,
} = require('./lib/cybersourceClient');
const {
  extractCardMetadata,
  mergeTmsInstrumentIdentifier,
  readCards,
  writeCards,
  findCardById,
  updateCardById,
  createLocalCardId,
  appendPayment,
  buildCardRecordFromExtracted,
} = require('./lib/cardVault');

const app = express();

function decodeJwtPayload(jwt) {
  const token = (jwt || '').trim();
  const parts = token.split('.');
  if (parts.length < 2) {
    throw new Error('Invalid JWT format');
  }
  const payloadBase64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
  const paddedPayload = payloadBase64 + '='.repeat((4 - (payloadBase64.length % 4)) % 4);
  return JSON.parse(Buffer.from(paddedPayload, 'base64').toString('utf8'));
}

function normalizeCaptureContextRequest(input) {
  const source = input && typeof input === 'object' ? { ...input } : {};
  const inputData = source.data && typeof source.data === 'object' ? { ...source.data } : {};
  let normalizedOrderInformation = null;

  if ('orderInformation' in source) {
    normalizedOrderInformation = source.orderInformation;
  } else if ('orderInformation' in inputData) {
    normalizedOrderInformation = inputData.orderInformation;
  }

  delete source.orderInformation;
  delete inputData.orderInformation;

  if (
    source.paymentConfigurations &&
    typeof source.paymentConfigurations === 'object' &&
    Object.prototype.hasOwnProperty.call(source.paymentConfigurations, 'PANENTRY')
  ) {
    delete source.paymentConfigurations.PANENTRY;
  }

  if (Object.prototype.hasOwnProperty.call(source, 'consumerAuthentication')) {
    delete source.consumerAuthentication;
  }

  if (!source.captureMandate || typeof source.captureMandate !== 'object') {
    source.captureMandate = {};
  }
  if (!source.completeMandate || typeof source.completeMandate !== 'object') {
    source.completeMandate = {};
  }
  if (!source.completeMandate.tms || typeof source.completeMandate.tms !== 'object') {
    source.completeMandate.tms = {};
  }

  source.data = {
    ...(Object.keys(inputData).length > 0 ? inputData : {}),
    ...(normalizedOrderInformation ? { orderInformation: normalizedOrderInformation } : {}),
  };

  const amountDetails = source?.data?.orderInformation?.amountDetails;
  if (amountDetails && Object.prototype.hasOwnProperty.call(amountDetails, 'totalAmount')) {
    const numericAmount = Number(amountDetails.totalAmount);
    if (!Number.isFinite(numericAmount) || numericAmount <= 0) {
      amountDetails.totalAmount = '1.00';
    }
  }

  if (!source.captureMandate.billingType) source.captureMandate.billingType = 'NONE';
  if (source.captureMandate.requestEmail === undefined) source.captureMandate.requestEmail = false;
  if (source.captureMandate.requestPhone === undefined) source.captureMandate.requestPhone = false;
  if (source.captureMandate.requestShipping === undefined) source.captureMandate.requestShipping = false;
  if (source.captureMandate.requestSaveCredentials === undefined) {
    source.captureMandate.requestSaveCredentials = false;
  }

  if (!source.completeMandate.type) source.completeMandate.type = 'AUTH';
  if (!source.completeMandate.consumerAuthentication) {
    source.completeMandate.consumerAuthentication = 'NONE';
  }
  if (source.completeMandate.tms.tokenCreate === undefined) source.completeMandate.tms.tokenCreate = true;
  if (!Array.isArray(source.completeMandate.tms.tokenTypes) || source.completeMandate.tms.tokenTypes.length === 0) {
    source.completeMandate.tms.tokenTypes = ['instrumentIdentifier', 'paymentInstrument'];
  }

  return source;
}

function buildSavedCardRecord(extracted) {
  const base = buildCardRecordFromExtracted(extracted);
  return {
    id: createLocalCardId(),
    ...base,
    createdAt: new Date().toISOString(),
  };
}

function enrichCardFromTms(instrumentIdentifierId) {
  return getInstrumentIdentifier(instrumentIdentifierId)
    .then(({ data }) => ({ ok: true, data }))
    .catch(({ error, response }) => ({
      ok: false,
      status: response?.status || response?.statusCode || error?.status || 500,
      message: parseResponseBody(response)?.message || error?.message || 'TMS lookup failed',
    }));
}

function countSuccessfulPaymentsForCard(cardId) {
  const paymentsPath = path.join(__dirname, './Data/payments.json');
  if (!fs.existsSync(paymentsPath)) return 0;
  try {
    const raw = fs.readFileSync(paymentsPath, 'utf8').trim();
    if (!raw) return 0;
    const payments = JSON.parse(raw);
    if (!Array.isArray(payments)) return 0;
    return payments.filter(
      (p) =>
        p.cardId === cardId &&
        (p.status === 'AUTHORIZED' || p.status === 'CAPTURED' || p.status === 'PENDING'),
    ).length;
  } catch {
    return 0;
  }
}

function renderCompleteResponse(res, payload) {
  return res.render('completeResponse', payload);
}

app.set('views', path.join(__dirname, 'views'));
app.set('view engine', 'ejs');

app.use(logger('dev'));
app.use(express.json());
app.use(express.urlencoded({ extended: false }));
app.use(cookieParser());
app.use(express.static(path.join(__dirname, 'public')));

app.use('/', indexRouter);
app.use('/users', usersRouter);

app.get('/ucoverview', function (req, res) {
  try {
    const filePath = path.join(__dirname, './Data/default-uc-capture-context-request.json');
    const fileContent = fs.readFileSync(filePath, 'utf-8');
    res.render('uc-overview', { jsonRequest: fileContent });
  } catch (error) {
    res.send('Error : ' + error);
  }
});

app.post('/capture-context', function (req, res) {
  try {
    const requestObj = JSON.parse(req.body.captureContextRequest);
    const normalized = normalizeCaptureContextRequest(requestObj);
    const protocol = req.headers['x-forwarded-proto']?.split(',')[0].trim() || req.protocol;
    const requestOrigin = `${protocol}://${req.get('host')}`;
    normalized.targetOrigins = [requestOrigin];

    callCybersourceApi({
      path: '/uc/v1/sessions',
      method: 'POST',
      body: normalized,
      contentTypes: ['application/json;charset=utf-8'],
      accepts: ['application/jwt'],
      returnType: 'String',
    })
      .then(({ data }) => {
        const decodedData = decodeJwtPayload(data);
        res.render('capture-context', {
          captureConext: data,
          decodedData: JSON.stringify(decodedData, null, 2),
        });
      })
      .catch(({ error, response }) => {
        const statusCode = response?.status || response?.statusCode || error?.status || null;
        const responseBody = response?.text || response?.body || null;
        const debugPayload = {
          message: error?.message || 'Capture context request failed',
          statusCode,
          reason: error?.reason || null,
          responseBody,
        };
        console.error('\nCapture context error:', JSON.stringify(debugPayload, null, 2));
        res.status(statusCode || 500).send('Error : ' + JSON.stringify(debugPayload));
      });
  } catch (error) {
    console.log('\nException on calling the API : ' + error);
    res.send('Error : ' + error);
  }
});

app.post('/checkout', function (req, res) {
  try {
    const captureContext = req.body.captureContext?.trim() || '';
    res.render('checkout', { captureContext });
  } catch (error) {
    res.send('Error : ' + error);
  }
});

app.post('/completePaymentResponse', function (req, res) {
  try {
    const completeResponseJwt = req.body.response?.trim() || '';
    if (!completeResponseJwt) {
      throw new Error('No complete response JWT received from checkout.complete()');
    }

    const decodedData = decodeJwtPayload(completeResponseJwt);
    let extracted = extractCardMetadata(decodedData);
    const transactionSummary = {
      status: decodedData.status || decodedData.details?.status || null,
      outcome: decodedData.outcome || decodedData.details?.outcome || null,
      message: decodedData.message || decodedData.details?.message || null,
      instrumentIdentifierSource: extracted.instrumentIdentifierSource,
    };

    if (!extracted.instrumentIdentifierId) {
      return renderCompleteResponse(res, {
        response: completeResponseJwt,
        decodedData: JSON.stringify(decodedData, null, 2),
        savedCard: '{}',
        cardSaved: false,
        tmsWarning: null,
        transactionSummary: JSON.stringify(transactionSummary, null, 2),
        upstreamDebug: JSON.stringify(
          {
            warning: 'No instrument identifier found in complete response; card not saved',
            extractionCandidates: extracted.candidates,
            decoded: decodedData,
          },
          null,
          2,
        ),
      });
    }

    const finishSave = (enrichedExtracted, tmsDebug) => {
      const cardRecord = buildSavedCardRecord(enrichedExtracted);
      const cards = readCards();
      cards.push(cardRecord);
      writeCards(cards);

      return renderCompleteResponse(res, {
        response: completeResponseJwt,
        decodedData: JSON.stringify(decodedData, null, 2),
        savedCard: JSON.stringify(cardRecord, null, 2),
        cardSaved: true,
        tmsWarning: tmsDebug?.warning || null,
        transactionSummary: JSON.stringify(transactionSummary, null, 2),
        upstreamDebug: JSON.stringify(
          {
            cardSaved: true,
            source: 'completeResponse',
            extractionCandidates: extracted.candidates,
            tmsEnrichment: tmsDebug,
          },
          null,
          2,
        ),
      });
    };

    return enrichCardFromTms(extracted.instrumentIdentifierId).then((tmsResult) => {
      let tmsDebug = { instrumentIdentifierId: extracted.instrumentIdentifierId };
      if (tmsResult.ok) {
        extracted = mergeTmsInstrumentIdentifier(extracted, tmsResult.data);
        tmsDebug = { ...tmsDebug, status: 'ok', state: tmsResult.data?.state || null };
      } else {
        tmsDebug = {
          ...tmsDebug,
          status: tmsResult.status,
          warning:
            'TMS could not load instrument identifier — pay may fail until token is visible in Business Center.',
          message: tmsResult.message,
        };
      }
      return finishSave(extracted, tmsDebug);
    });
  } catch (error) {
    res.send('Error : ' + error);
  }
});

app.get('/cards', function (req, res) {
  try {
    const cards = readCards().sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
    res.render('cards', { cards });
  } catch (error) {
    res.send('Error : ' + error);
  }
});

app.post('/cards/delete', function (req, res) {
  try {
    const id = req.body.id;
    const cards = readCards();
    const filtered = cards.filter((card) => card.id !== id);
    writeCards(filtered);
    res.redirect('/cards');
  } catch (error) {
    res.send('Error : ' + error);
  }
});

app.get('/pay', function (req, res) {
  try {
    const cards = readCards().sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
    const preselectedCardId = req.query.cardId || '';
    res.render('pay', { cards, preselectedCardId, error: null });
  } catch (error) {
    res.send('Error : ' + error);
  }
});

app.post('/pay', function (req, res) {
  const cardId = (req.body.cardId || '').trim();
  const amountRaw = (req.body.amount || '').trim();
  const currency = ((req.body.currency || 'USD').trim() || 'USD').toUpperCase();
  const payMode = (req.body.payMode || 'auto').trim();
  const cards = readCards();

  const renderPayFormWithError = (errorMessage) => {
    res.status(400).render('pay', {
      cards,
      preselectedCardId: cardId,
      error: errorMessage,
    });
  };

  const renderPayResult = (statusCode, payload) => {
    res.status(statusCode).render('pay-result', payload);
  };

  if (!cardId) {
    return renderPayFormWithError('Select a saved card.');
  }

  let card = findCardById(cardId);
  if (!card) {
    return renderPayFormWithError('Saved card not found.');
  }

  const instrumentIdentifierId =
    card.instrumentIdentifierId || card.instrumentIdentifierToken || null;
  if (!instrumentIdentifierId && !card.paymentInstrumentId) {
    return renderPayFormWithError('Card is missing instrumentIdentifierId and paymentInstrumentId.');
  }

  const numericAmount = Number(amountRaw);
  if (!Number.isFinite(numericAmount) || numericAmount <= 0) {
    return renderPayFormWithError('Enter a valid amount greater than zero.');
  }

  const totalAmount = numericAmount.toFixed(2);
  const clientReferenceCode = `pay_${Date.now()}`;
  const priorSuccessCount = countSuccessfulPaymentsForCard(cardId);
  const useMit =
    payMode === 'mit' || (payMode === 'auto' && priorSuccessCount > 0);
  const paymentModeLabel = useMit ? 'MIT' : 'CIT';

  const runPayment = (paymentCard, tmsDiagnostic) => {
    const paymentBody = useMit
      ? buildMitPaymentBody({
          card: paymentCard,
          totalAmount,
          currency,
          clientReferenceCode,
        })
      : buildCitPaymentBody({
          card: paymentCard,
          totalAmount,
          currency,
          clientReferenceCode,
        });

    return createPayment(paymentBody)
      .then(({ data, response }) => {
        const parsed = parseCybersourceJson(data);
        const status = parsed?.status || null;
        const success = status === 'AUTHORIZED' || status === 'PENDING' || status === 'CAPTURED';

        if (success) {
          appendPayment({
            id: clientReferenceCode,
            cardId: card.id,
            instrumentIdentifierId: paymentCard.instrumentIdentifierId || null,
            paymentInstrumentId: paymentCard.paymentInstrumentId || null,
            amount: totalAmount,
            currency,
            paymentMode: paymentModeLabel,
            cybersourcePaymentId: parsed?.id || null,
            status,
            approvalCode: parsed?.processorInformation?.approvalCode || null,
            createdAt: new Date().toISOString(),
          });
        }

        renderPayResult(200, {
          success,
          card: paymentCard,
          amount: totalAmount,
          currency,
          clientReferenceCode,
          paymentMode: paymentModeLabel,
          status,
          approvalCode: parsed?.processorInformation?.approvalCode || null,
          responseCode: parsed?.processorInformation?.responseCode || null,
          errorInformation: parsed?.errorInformation || null,
          tmsDiagnostic,
          merchantHint: null,
          responseJson: JSON.stringify(parsed, null, 2),
          httpStatus: response?.status || response?.statusCode || 200,
        });
      })
      .catch(({ error, response }) => {
        const statusCode = response?.status || response?.statusCode || error?.status || 500;
        const parsed = parseResponseBody(response);
        const rawText = response?.text || response?.body;
        const message =
          parsed?.errorInformation?.message ||
          parsed?.message ||
          (typeof rawText === 'string' ? rawText.replace(/^"|"$/g, '') : null) ||
          error?.message ||
          'Payment failed';

        let merchantHint = null;
        if (statusCode === 404) {
          merchantHint =
            '404 usually means PTS/TMS is not provisioned for this merchant, or the saved token is not visible to Payments. ' +
            'In test Business Center: enable card processing + TMS, confirm REST key scope, then re-enroll the card.';
        }

        renderPayResult(statusCode, {
          success: false,
          card: paymentCard,
          amount: totalAmount,
          currency,
          clientReferenceCode,
          paymentMode: paymentModeLabel,
          status: parsed?.status || 'FAILED',
          approvalCode: null,
          responseCode: parsed?.processorInformation?.responseCode || null,
          errorInformation: parsed?.errorInformation || { message },
          tmsDiagnostic,
          merchantHint,
          responseJson: JSON.stringify({ error: error?.message, parsed, paymentBody }, null, 2),
          httpStatus: statusCode,
        });
      });
  };

  return enrichCardFromTms(instrumentIdentifierId).then((tmsResult) => {
    const tmsDiagnostic = {
      instrumentIdentifierId,
      lookupOk: tmsResult.ok,
      lookupStatus: tmsResult.ok ? 200 : tmsResult.status,
    };

    if (!tmsResult.ok && tmsResult.status === 404) {
      return renderPayResult(404, {
        success: false,
        card,
        amount: totalAmount,
        currency,
        clientReferenceCode,
        paymentMode: paymentModeLabel,
        status: 'FAILED',
        approvalCode: null,
        responseCode: null,
        errorInformation: {
          message:
            'Instrument identifier not found in TMS. Re-add the card or check Token Management in Business Center.',
        },
        tmsDiagnostic,
        merchantHint:
          'TMS returned 404 for this instrument identifier — standalone POST /pts/v2/payments will likely fail too.',
        responseJson: JSON.stringify(tmsDiagnostic, null, 2),
        httpStatus: 404,
      });
    }

    if (tmsResult.ok) {
      const enriched = mergeTmsInstrumentIdentifier(
        {
          instrumentIdentifierId,
          paymentInstrumentId: card.paymentInstrumentId,
          brand: card.brand,
          last4: card.last4,
          expMonth: card.expMonth,
          expYear: card.expYear,
        },
        tmsResult.data,
      );
      card = updateCardById(cardId, buildCardRecordFromExtracted(enriched)) || { ...card, ...enriched };
      tmsDiagnostic.tmsState = tmsResult.data?.state || null;
    }

    return runPayment(card, tmsDiagnostic);
  });
});

app.use(function (req, res, next) {
  next(createError(404));
});

app.use(function (err, req, res, next) {
  res.locals.message = err.message;
  res.locals.error = req.app.get('env') === 'development' ? err : {};
  res.status(err.status || 500);
  res.render('error');
});

module.exports = app;
