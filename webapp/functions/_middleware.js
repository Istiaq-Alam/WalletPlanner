/**
 * Security headers for every Pages response, static files included.
 *
 * public/_headers only covers files the edge serves as cache hits. This
 * middleware runs for each request, so the app shell, the admin page and the
 * API all answer with the same policy.
 */
import { hardenResponse } from '../src/security.js';

export const onRequest = async (context) => hardenResponse(await context.next(), new URL(context.request.url));
