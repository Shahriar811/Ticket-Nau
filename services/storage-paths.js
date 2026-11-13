const path = require('node:path');

const dataDir = process.env.TICKET_NAU_DATA_DIR || process.env.RAILWAY_VOLUME_MOUNT_PATH;

const databasePath = process.env.TICKET_NAU_DB_PATH ||
  (dataDir ? path.join(dataDir, 'ticket_nau.db') : path.join(__dirname, '../database/ticket_nau.db'));
const uploadsDir = dataDir ? path.join(dataDir, 'uploads') : path.join(__dirname, '../public/uploads');

module.exports = { databasePath, uploadsDir };
