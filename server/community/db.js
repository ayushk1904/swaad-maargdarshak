import { MongoClient } from 'mongodb';

let clientPromise;

export async function getCommunityDb() {
  if (!process.env.MONGODB_URI) {
    throw httpError(500, 'MongoDB is not configured. Add MONGODB_URI to .env and restart the server.');
  }

  clientPromise ||= new MongoClient(process.env.MONGODB_URI, mongoClientOptions()).connect();
  const client = await clientPromise;
  return client.db(process.env.MONGODB_DB || 'swaad_maargdarshak');
}

function mongoClientOptions() {
  return {
    serverSelectionTimeoutMS: Number(process.env.MONGODB_SERVER_SELECTION_TIMEOUT_MS) || 8000,
    connectTimeoutMS: Number(process.env.MONGODB_CONNECT_TIMEOUT_MS) || 8000,
    ...(process.env.MONGODB_TLS_ALLOW_INVALID_CERTIFICATES === 'true'
      ? { tlsAllowInvalidCertificates: true }
      : {})
  };
}

function httpError(status, publicMessage) {
  const error = new Error(publicMessage);
  error.status = status;
  error.publicMessage = publicMessage;
  return error;
}
