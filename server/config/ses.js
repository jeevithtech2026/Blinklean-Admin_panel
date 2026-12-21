const { SESClient } = require('@aws-sdk/client-ses');
const fs = require('fs');
const path = require('path');
const dotenv = require('dotenv');

const clientConfig = {
  region: process.env.SES_REGION || process.env.AWS_REGION || 'ap-south-1',
};

const isLambda = !!process.env.AWS_LAMBDA_FUNCTION_NAME;
const isProduction = process.env.NODE_ENV === 'production';

if (!isLambda && !isProduction) {
  const envPath = path.resolve(__dirname, '../.env');
  if (fs.existsSync(envPath)) {
    try {
      const envConfig = dotenv.parse(fs.readFileSync(envPath));
      if (envConfig.SES_REGION) {
        clientConfig.region = envConfig.SES_REGION;
      }
      if (envConfig.AWS_ACCESS_KEY_ID && envConfig.AWS_SECRET_ACCESS_KEY) {
        clientConfig.credentials = {
          accessKeyId: envConfig.AWS_ACCESS_KEY_ID,
          secretAccessKey: envConfig.AWS_SECRET_ACCESS_KEY,
        };
      }
    } catch (err) {
      console.error('[SES Config] Failed to parse local .env file:', err.message);
    }
  }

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

const sesClient = new SESClient(clientConfig);

module.exports = { sesClient };
