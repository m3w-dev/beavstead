import { toNextJsHandler } from 'better-auth/next-js';
import { createAuthHandler, getAuth } from '@/features/auth';

const handler = toNextJsHandler(createAuthHandler(getAuth));

export const { GET, POST, PATCH, PUT, DELETE } = handler;
