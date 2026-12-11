'use strict';
const { handler } = require('../../src/serverless/boot');

exports.handler = async (event, context) => {
  context.callbackWaitsForEmptyEventLoop = false;
  return handler(event, context);
};
