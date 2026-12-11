const { resolve } = require('node:path');
const { buildMacUpdateStatusHelper } = require('../../../../apps/desktop/scripts/update-status-packaging.cjs');

module.exports = (context) =>
  buildMacUpdateStatusHelper(context, resolve(__dirname, '../../../../apps/desktop'));
