// @ts-check
'use strict';
const path = require('node:path');
const { createRequire } = require('node:module');

/** Firestore y Auth del proyecto pedido, con la librería de functions/. @param {string} projectId */
function conectar(projectId) {
  const admin = createRequire(path.join(__dirname, '../../functions/package.json'))(
    'firebase-admin'
  );
  admin.initializeApp({ projectId });
  return { db: admin.firestore(), authAdmin: admin.auth() };
}

module.exports = { conectar };
