import { httpRouter } from 'convex/server';

import { receive as polarReceive } from './polarWebhook';
import { receive as stripeReceive } from './stripeWebhook';

/** HTTP routes for signed Polar and Stripe subscription deliveries. */
const http = httpRouter();

http.route({ path: '/webhooks/polar', method: 'POST', handler: polarReceive });
http.route({ path: '/webhooks/stripe', method: 'POST', handler: stripeReceive });

export default http;
