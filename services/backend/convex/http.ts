import { httpRouter } from 'convex/server';

import { receive } from './polarWebhook';

/** HTTP routes. Polar posts signed subscription deliveries to the webhook path. */
const http = httpRouter();

http.route({ path: '/webhooks/polar', method: 'POST', handler: receive });

export default http;
