const createError = require('http-errors');
const express = require('express');
const path = require('path');
const cookieParser = require('cookie-parser');
const logger = require('morgan');

const fs = require('fs');
require('dotenv').config();

const indexRouter = require('./routes/index');
const usersRouter = require('./routes/users');

const cybersourceRestApi = require('cybersource-rest-client');
const configuration = require('./Data/Configuration');

const app = express();
const CARDS_FILE_PATH = path.join(__dirname, './Data/cards.json');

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
  const source = (input && typeof input === 'object') ? { ...input } : {};
  const inputData = (source.data && typeof source.data === 'object') ? { ...source.data } : {};
  let normalizedOrderInformation = null;

  if ('orderInformation' in source) {
    normalizedOrderInformation = source.orderInformation;
  } else if ('orderInformation' in inputData) {
    normalizedOrderInformation = inputData.orderInformation;
  }

  delete source.orderInformation;
  delete inputData.orderInformation;

  // PANENTRY is implicit and should not be sent in paymentConfigurations.
  if (
    source.paymentConfigurations &&
    typeof source.paymentConfigurations === 'object' &&
    Object.prototype.hasOwnProperty.call(source.paymentConfigurations, 'PANENTRY')
  ) {
    delete source.paymentConfigurations.PANENTRY;
  }

  // Some merchant schemas reject top-level consumerAuthentication in /uc/v1/sessions.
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
    ...(normalizedOrderInformation ? { orderInformation: normalizedOrderInformation } : {})
  };

  const amountDetails = source?.data?.orderInformation?.amountDetails;
  if (amountDetails && Object.prototype.hasOwnProperty.call(amountDetails, 'totalAmount')) {
    const numericAmount = Number(amountDetails.totalAmount);
    if (!Number.isFinite(numericAmount) || numericAmount <= 0) {
      amountDetails.totalAmount = '1.00';
    }
  }

  // Force vault-friendly defaults for this POC while keeping user overrides when valid.
  if (!source.captureMandate.billingType) source.captureMandate.billingType = 'NONE';
  if (source.captureMandate.requestEmail === undefined) source.captureMandate.requestEmail = false;
  if (source.captureMandate.requestPhone === undefined) source.captureMandate.requestPhone = false;
  if (source.captureMandate.requestShipping === undefined) source.captureMandate.requestShipping = false;
  if (source.captureMandate.requestSaveCredentials === undefined) source.captureMandate.requestSaveCredentials = false;

  if (!source.completeMandate.type) source.completeMandate.type = 'AUTH';
  if (!source.completeMandate.consumerAuthentication) source.completeMandate.consumerAuthentication = 'NONE';
  if (source.completeMandate.tms.tokenCreate === undefined) source.completeMandate.tms.tokenCreate = true;
  if (!Array.isArray(source.completeMandate.tms.tokenTypes) || source.completeMandate.tms.tokenTypes.length === 0) {
    source.completeMandate.tms.tokenTypes = ['instrumentIdentifier'];
  }

  return source;
}

function callCybersourceApi({ path, method, body, accepts, contentTypes, returnType, pathParams }) {
  return new Promise((resolve, reject) => {
    try {
      const configObject = new configuration();
      const apiClient = new cybersourceRestApi.ApiClient();
      apiClient.setConfiguration(configObject);

      apiClient.callApi(
        path,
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
        }
      );
    } catch (error) {
      reject({ error, response: null });
    }
  });
}

function ensureCardsFile() {
  if (!fs.existsSync(CARDS_FILE_PATH)) {
    fs.writeFileSync(CARDS_FILE_PATH, '[]', 'utf8');
  }
}

function readCards() {
  ensureCardsFile();
  const raw = fs.readFileSync(CARDS_FILE_PATH, 'utf8').trim();
  if (!raw) {
    return [];
  }
  const parsed = JSON.parse(raw);
  return Array.isArray(parsed) ? parsed : [];
}

function writeCards(cards) {
  fs.writeFileSync(CARDS_FILE_PATH, JSON.stringify(cards, null, 2), 'utf8');
}

function createLocalCardId() {
  return `card_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

function getByPath(obj, pathExpression) {
  return pathExpression.split('.').reduce((acc, key) => {
    if (acc && Object.prototype.hasOwnProperty.call(acc, key)) {
      return acc[key];
    }
    return undefined;
  }, obj);
}

function pickFirstValue(decodedData, pathList) {
  for (const pathKey of pathList) {
    const value = getByPath(decodedData, pathKey);
    if (value !== undefined && value !== null && String(value).trim() !== '') {
      return { path: pathKey, value: String(value).trim() };
    }
  }
  return { path: null, value: null };
}

function extractCardMetadata(decodedData) {
  const tokenCandidate = pickFirstValue(decodedData, [
    'metadata.instrumentIdentifierId',
    'metadata.instrumentIdentifierToken',
    'tokenInformation.instrumentIdentifier.id',
    'tokenInformation.instrumentIdentifier.token',
    'paymentInformation.instrumentIdentifier.id',
    'paymentInformation.instrumentIdentifier.token',
    'instrumentIdentifier.id',
    'instrumentIdentifier.token'
  ]);

  const brandCandidate = pickFirstValue(decodedData, [
    'paymentInformation.card.type',
    'paymentInformation.card.brand',
    'card.type',
    'card.brand'
  ]);

  const last4Candidate = pickFirstValue(decodedData, [
    'paymentInformation.card.numberLast4',
    'paymentInformation.card.last4',
    'paymentInformation.card.suffix',
    'card.numberLast4',
    'card.last4',
    'card.suffix'
  ]);

  const expMonthCandidate = pickFirstValue(decodedData, [
    'paymentInformation.card.expirationMonth',
    'card.expirationMonth',
    'card.expMonth'
  ]);

  const expYearCandidate = pickFirstValue(decodedData, [
    'paymentInformation.card.expirationYear',
    'card.expirationYear',
    'card.expYear'
  ]);

  const candidates = {
    token: tokenCandidate,
    brand: brandCandidate,
    last4: last4Candidate,
    expMonth: expMonthCandidate,
    expYear: expYearCandidate
  };

  return {
    instrumentIdentifierToken: tokenCandidate.value,
    instrumentIdentifierSource: tokenCandidate.path,
    brand: brandCandidate.value,
    last4: last4Candidate.value,
    expMonth: expMonthCandidate.value,
    expYear: expYearCandidate.value,
    candidates
  };
}

// view engine setup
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
    //can make configuration changes in the json file or via the UI
    const filePath = path.join(__dirname, './Data/default-uc-capture-context-request.json');
    const fileContent = fs.readFileSync(filePath, "utf-8");
    res.render('uc-overview', {jsonRequest: fileContent});               
  } catch (error) {
      res.send('Error : ' + error + ' Error status code : ' + error.statusCode);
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
      returnType: 'String'
    }).then(({ data }) => {
      const decodedData = decodeJwtPayload(data);
      res.render('capture-context', {
        captureConext: data,
        decodedData: JSON.stringify(decodedData, null, 2)
      });
    }).catch(({ error, response }) => {
      const statusCode = response?.status || response?.statusCode || error?.status || null;
      const responseBody = response?.text || response?.body || null;
      const debugPayload = {
        message: error?.message || 'Capture context request failed',
        statusCode,
        reason: error?.reason || null,
        responseBody
      };
      console.error('\nCapture context error:', JSON.stringify(debugPayload, null, 2));
      res.status(statusCode || 500).send('Error : ' + JSON.stringify(debugPayload));
    });
  }
  catch (error) {
    console.log('\nException on calling the API : ' + error);
    res.send('Error : ' + error);
  }
});

app.post('/checkout', function (req, res) {
  try {
    const captureContext = req.body.captureContext?.trim() || '';
    res.render('checkout', { captureContext });
  } catch(error) {
      res.send('Error : ' + error + ' Error status code : ' + error.statusCode);
  }
});

app.post('/completePaymentResponse', function (req, res) {
  try {
    const completeResponseJwt = req.body.response?.trim() || '';
    if (!completeResponseJwt) {
      throw new Error('No complete response JWT received from checkout.complete()');
    }

    const decodedData = decodeJwtPayload(completeResponseJwt);
    const extracted = extractCardMetadata(decodedData);
    const transactionSummary = {
      status: decodedData.status || null,
      outcome: decodedData.outcome || null,
      message: decodedData.message || null,
      instrumentIdentifierSource: extracted.instrumentIdentifierSource
    };

    const saveCardAndRender = (cardData, debugPayload) => {
      const cards = readCards();
      const cardRecord = {
        id: createLocalCardId(),
        instrumentIdentifierToken: cardData.instrumentIdentifierToken,
        brand: cardData.brand || 'UNKNOWN',
        last4: cardData.last4 || '****',
        expMonth: cardData.expMonth || null,
        expYear: cardData.expYear || null,
        createdAt: new Date().toISOString()
      };
      cards.push(cardRecord);
      writeCards(cards);

      return res.render('completeResponse', {
        response: completeResponseJwt,
        decodedData: JSON.stringify(decodedData, null, 2),
        savedCard: JSON.stringify(cardRecord, null, 2),
        transactionSummary: JSON.stringify(transactionSummary, null, 2),
        upstreamDebug: JSON.stringify(debugPayload, null, 2)
      });
    };

    if (extracted.instrumentIdentifierToken) {
      return saveCardAndRender(extracted, {
        cardSaved: true,
        source: 'completeResponse',
        extractionCandidates: extracted.candidates
      });
    }

    const fallbackJti = decodedData?.metadata?.ttJti || decodedData?.metadata?.ccJti || null;
    if (fallbackJti) {
      return callCybersourceApi({
        path: '/up/v1/payment-details/{jti}',
        method: 'GET',
        pathParams: { jti: fallbackJti },
        body: null,
        contentTypes: ['application/json;charset=utf-8'],
        accepts: ['application/json'],
        returnType: 'String'
      }).then(({ data }) => {
        let parsed = data;
        if (typeof data === 'string') {
          try {
            parsed = JSON.parse(data);
          } catch (error) {
            parsed = {};
          }
        }
        const extractedFromDetails = extractCardMetadata(parsed);
        if (extractedFromDetails.instrumentIdentifierToken) {
          return saveCardAndRender(extractedFromDetails, {
            cardSaved: true,
            source: 'paymentDetailsFallback',
            fallbackJti,
            extractionCandidates: extractedFromDetails.candidates,
            paymentDetailsResponse: parsed
          });
        }

        return res.render('completeResponse', {
          response: completeResponseJwt,
          decodedData: JSON.stringify(decodedData, null, 2),
          savedCard: '{}',
          transactionSummary: JSON.stringify(transactionSummary, null, 2),
          upstreamDebug: JSON.stringify({
            warning: 'No instrument identifier token found in complete response or payment-details fallback',
            fallbackJti,
            completeExtractionCandidates: extracted.candidates,
            paymentDetailsExtractionCandidates: extractedFromDetails.candidates,
            decoded: decodedData,
            paymentDetailsResponse: parsed
          }, null, 2)
        });
      }).catch(({ error, response }) => {
        return res.render('completeResponse', {
          response: completeResponseJwt,
          decodedData: JSON.stringify(decodedData, null, 2),
          savedCard: '{}',
          transactionSummary: JSON.stringify(transactionSummary, null, 2),
          upstreamDebug: JSON.stringify({
            warning: 'No instrument identifier token found in complete response; payment-details fallback failed',
            fallbackJti,
            extractionCandidates: extracted.candidates,
            decoded: decodedData,
            paymentDetailsFallbackError: error,
            paymentDetailsFallbackStatus: response?.status || response?.statusCode || error?.status || null
          }, null, 2)
        });
      });
    }

    return res.render('completeResponse', {
      response: completeResponseJwt,
      decodedData: JSON.stringify(decodedData, null, 2),
      savedCard: '{}',
      transactionSummary: JSON.stringify(transactionSummary, null, 2),
      upstreamDebug: JSON.stringify({
        warning: 'No instrument identifier token found in complete response; card not saved',
        metadata: decodedData?.metadata || null,
        fallbackAttempted: false,
        extractionCandidates: extracted.candidates,
        decoded: decodedData
      }, null, 2)
    });
  } catch (error) {
      res.send('Error : ' + error + ' Error status code : ' + error.statusCode);
  }  
});  

app.get('/cards', function (req, res) {
  try {
    const cards = readCards().sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
    res.render('cards', { cards });
  } catch (error) {
    res.send('Error : ' + error + ' Error status code : ' + error.statusCode);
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
    res.send('Error : ' + error + ' Error status code : ' + error.statusCode);
  }
});

// catch 404 and forward to error handler
app.use(function(req, res, next) {
  next(createError(404));
});

// error handler
app.use(function(err, req, res, next) {
  // set locals, only providing error in development
  res.locals.message = err.message;
  res.locals.error = req.app.get('env') === 'development' ? err : {};

  // render the error page
  res.status(err.status || 500);
  res.render('error');
});

module.exports = app;
