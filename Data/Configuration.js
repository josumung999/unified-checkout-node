'use strict';

const AuthenticationType = 'http_signature';
const RunEnvironment =
  process.env.CYBERSOURCE_RUN_ENVIRONMENT || 'apitest.cybersource.com';

const MerchantId = process.env.CYBERSOURCE_MERCHANT_ID || '';
const MerchantKeyId = process.env.CYBERSOURCE_MERCHANT_KEY_ID || '';
const MerchantSecretKey = process.env.CYBERSOURCE_MERCHANT_SECRET_KEY || '';

const KeysDirectory = process.env.CYBERSOURCE_KEYS_DIRECTORY || 'Resource';
const KeyFileName = process.env.CYBERSOURCE_KEY_FILE_NAME || MerchantId;
const KeyAlias = process.env.CYBERSOURCE_KEY_ALIAS || MerchantId;
const KeyPass = process.env.CYBERSOURCE_KEY_PASS || MerchantId;

const UseMetaKey = process.env.CYBERSOURCE_USE_META_KEY === 'true';
const PortfolioID = process.env.CYBERSOURCE_PORTFOLIO_ID || '';

const EnableLog = (process.env.CYBERSOURCE_ENABLE_LOG || 'true') === 'true';
const LogFileName = process.env.CYBERSOURCE_LOG_FILE_NAME || 'cybs';
const LogDirectory = process.env.CYBERSOURCE_LOG_DIRECTORY || 'log';
const LogfileMaxSize = process.env.CYBERSOURCE_LOG_FILE_MAX_SIZE || '5242880';
const EnableMasking = true;

const PemFileDirectory = 'Resource/NetworkTokenCert.pem';
const DefaultDeveloperId = '';

/**
 * Fail fast when HTTP signature credentials are missing.
 */
function validateConfiguration() {
  const missing = [];
  if (!MerchantId.trim()) missing.push('CYBERSOURCE_MERCHANT_ID');
  if (!MerchantKeyId.trim()) missing.push('CYBERSOURCE_MERCHANT_KEY_ID');
  if (!MerchantSecretKey.trim()) missing.push('CYBERSOURCE_MERCHANT_SECRET_KEY');
  if (missing.length > 0) {
    throw new Error(
      `Missing required environment variables: ${missing.join(', ')}. ` +
        'Copy .env.example to .env and fill in your sandbox merchant credentials.',
    );
  }
}

function Configuration() {
  return {
    authenticationType: AuthenticationType,
    runEnvironment: RunEnvironment,
    merchantID: MerchantId,
    merchantKeyId: MerchantKeyId,
    merchantsecretKey: MerchantSecretKey,
    keyAlias: KeyAlias,
    keyPass: KeyPass,
    keyFileName: KeyFileName,
    keysDirectory: KeysDirectory,
    useMetaKey: UseMetaKey,
    portfolioID: PortfolioID,
    pemFileDirectory: PemFileDirectory,
    defaultDeveloperId: DefaultDeveloperId,
    logConfiguration: {
      enableLog: EnableLog,
      logFileName: LogFileName,
      logDirectory: LogDirectory,
      logFileMaxSize: LogfileMaxSize,
      loggingLevel: 'debug',
      enableMasking: EnableMasking,
    },
  };
}

module.exports = Configuration;
module.exports.validateConfiguration = validateConfiguration;
