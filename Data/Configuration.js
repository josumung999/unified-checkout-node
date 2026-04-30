'use strict';

/*
* Merchant configuration properties are taken from Configuration module
*/

// common parameters
const AuthenticationType = 'http_signature';
const RunEnvironment = process.env.CYBERSOURCE_RUN_ENVIRONMENT || 'apitest.cybersource.com';


// http_signature parameters
//params for UC merchant or drop-in-ui
const MerchantId = process.env.CYBERSOURCE_MERCHANT_ID || '';
const MerchantKeyId = process.env.CYBERSOURCE_MERCHANT_KEY_ID || '';
const MerchantSecretKey = process.env.CYBERSOURCE_MERCHANT_SECRET_KEY || '';

// jwt parameters
const KeysDirectory = process.env.CYBERSOURCE_KEYS_DIRECTORY || 'Resource';
const KeyFileName = process.env.CYBERSOURCE_KEY_FILE_NAME || '';
const KeyAlias = process.env.CYBERSOURCE_KEY_ALIAS || '';
const KeyPass = process.env.CYBERSOURCE_KEY_PASS || '';

//meta key parameters
const UseMetaKey = process.env.CYBERSOURCE_USE_META_KEY === 'true';
const PortfolioID = process.env.CYBERSOURCE_PORTFOLIO_ID || '';

// logging parameters
const EnableLog = (process.env.CYBERSOURCE_ENABLE_LOG || 'true') === 'true';
const LogFileName = process.env.CYBERSOURCE_LOG_FILE_NAME || 'cybs';
const LogDirectory = process.env.CYBERSOURCE_LOG_DIRECTORY || 'log';
const LogfileMaxSize = process.env.CYBERSOURCE_LOG_FILE_MAX_SIZE || '5242880'; //10 MB In Bytes
const EnableMasking = true;

/*
PEM Key file path for decoding JWE Response Enter the folder path where the .pem file is located.
It is optional property, require adding only during JWE decryption.
*/
const PemFileDirectory = 'Resource/NetworkTokenCert.pem';

//Add the property if required to override the cybs default developerId in all request body
const DefaultDeveloperId = '';

// Constructor for Configuration
function Configuration() {

    var configObj = {
        'authenticationType': AuthenticationType,
        'runEnvironment': RunEnvironment,

        'merchantID': MerchantId,
        'merchantKeyId': MerchantKeyId,
        'merchantsecretKey': MerchantSecretKey,

        'keyAlias': KeyAlias,
        'keyPass': KeyPass,
        'keyFileName': KeyFileName,
        'keysDirectory': KeysDirectory,

        'useMetaKey': UseMetaKey,
        'portfolioID': PortfolioID,
        'pemFileDirectory': PemFileDirectory,
        'defaultDeveloperId': DefaultDeveloperId,
        'logConfiguration': {
            'enableLog': EnableLog,
            'logFileName': LogFileName,
            'logDirectory': LogDirectory,
            'logFileMaxSize': LogfileMaxSize,
            'loggingLevel': 'debug',
            'enableMasking': EnableMasking
        }
    };
    return configObj;

}

module.exports = Configuration;
