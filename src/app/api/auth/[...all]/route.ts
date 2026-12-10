import { getAuth } from '@/auth';
import { toNextJsHandler } from 'better-auth/next-js';

const handler = toNextJsHandler(async (request) => (await getAuth()).auth.handler(request));

export const { GET, POST, PATCH, PUT, DELETE } = handler;
