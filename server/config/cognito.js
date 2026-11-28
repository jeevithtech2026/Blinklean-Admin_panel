const { CognitoIdentityProviderClient } = require('@aws-sdk/client-cognito-identity-provider');
const fs = require('fs');
const path = require('path');
const dotenv = require('dotenv');

const clientConfig = {
  region: process.env.AWS_REGION || 'ap-south-1',
};

const DEFAULT_USER_POOL_ID = 'ap-south-1_ASeLJoGuQ';
const DEFAULT_CUSTOMER_USER_POOL_ID = 'ap-south-1_cND29vJXJ';
const DEFAULT_PARTNER_USER_POOL_ID = 'ap-south-1_yS1VWRSJh';
const DEFAULT_CLIENT_ID = '4svd4dair2i80eqindrhrpdrou';

let userPoolId = process.env.COGNITO_USER_POOL_ID || DEFAULT_USER_POOL_ID;
let customerUserPoolId = process.env.CUSTOMER_COGNITO_USER_POOL_ID || DEFAULT_CUSTOMER_USER_POOL_ID;
let partnerUserPoolId = process.env.PARTNER_COGNITO_USER_POOL_ID || DEFAULT_PARTNER_USER_POOL_ID;
let clientId = process.env.COGNITO_CLIENT_ID || DEFAULT_CLIENT_ID;
let clientSecret = process.env.COGNITO_CLIENT_SECRET || '4uq08n31ref8vq73c90ann7rg45m24t9avpfhkng9tmicuq3rk2';

// Parse server/.env file directly if it exists to override defaults
const envPath = path.resolve(__dirname, '../.env');
const isLambda = !!process.env.AWS_LAMBDA_FUNCTION_NAME;
const isProduction = process.env.NODE_ENV === 'production';

if (fs.existsSync(envPath)) {
  try {
    const envConfig = dotenv.parse(fs.readFileSync(envPath));
    userPoolId = process.env.COGNITO_USER_POOL_ID || envConfig.COGNITO_USER_POOL_ID || userPoolId;
    customerUserPoolId = process.env.CUSTOMER_COGNITO_USER_POOL_ID || envConfig.CUSTOMER_COGNITO_USER_POOL_ID || customerUserPoolId;
    partnerUserPoolId = process.env.PARTNER_COGNITO_USER_POOL_ID || envConfig.PARTNER_COGNITO_USER_POOL_ID || partnerUserPoolId;
    clientId = process.env.COGNITO_CLIENT_ID || envConfig.COGNITO_CLIENT_ID || clientId;
    clientSecret = process.env.COGNITO_CLIENT_SECRET !== undefined ? process.env.COGNITO_CLIENT_SECRET : (envConfig.COGNITO_CLIENT_SECRET || clientSecret);
    
    // Only load credentials from local file if not running on AWS Lambda/Production
    if (!isLambda && !isProduction) {
      if (envConfig.AWS_ACCESS_KEY_ID && envConfig.AWS_SECRET_ACCESS_KEY) {
        clientConfig.credentials = {
          accessKeyId: envConfig.AWS_ACCESS_KEY_ID,
          secretAccessKey: envConfig.AWS_SECRET_ACCESS_KEY,
        };
      }
    }
  } catch (err) {
    console.error('[Cognito Config] Failed to parse local .env file:', err.message);
  }
}

// Fallback to process.env for credentials if needed (only in local non-production environment)
if (!isLambda && !isProduction) {
  if (!clientConfig.credentials && process.env.AWS_ACCESS_KEY_ID && process.env.AWS_SECRET_ACCESS_KEY) {
    const credentials = {
      accessKeyId: process.env.AWS_ACCESS_KEY_ID,
      secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY,
    };
    if (process.env.AWS_SESSION_TOKEN) {
      credentials.sessionToken = process.env.AWS_SESSION_TOKEN;
    }
    clientConfig.credentials = credentials;
  }
}

const cognitoClient = new CognitoIdentityProviderClient(clientConfig);

module.exports = {
  cognitoClient,
  COGNITO_USER_POOL_ID: userPoolId,
  CUSTOMER_COGNITO_USER_POOL_ID: customerUserPoolId,
  PARTNER_COGNITO_USER_POOL_ID: partnerUserPoolId,
  COGNITO_CLIENT_ID: clientId,
  COGNITO_CLIENT_SECRET: clientSecret,
};
