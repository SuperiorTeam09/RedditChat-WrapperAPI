/**
 * A Cloudflare Worker to act as a secure proxy for the Reddit Matrix API.
 * This handles CORS preflight requests and forwards client requests to the
 * official Matrix API endpoints, mimicking a browser User-Agent to
 * avoid WAF blocks.
 */

// The base URL for the Reddit Matrix API
const MATRIX_API_BASE = 'https://matrix.redditspace.com';

// The origin to send to the Matrix API
const MATRIX_ORIGIN = 'https://www.reddit.com';

// --- BROWSER HEADERS ---
// These headers are added to mimic a real browser request
// and bypass Reddit's "whoa there, pardner!" WAF block.
const BROWSER_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36',
  'Accept-Language': 'en-US,en;q=0.9',
  'Sec-Ch-Ua': '"Google Chrome";v="141", "Not?A_Brand";v="8", "Chromium";v="141"',
  'Sec-Ch-Ua-Mobile': '?0',
  'Sec-Ch-Ua-Platform': '"Windows"',
  'Sec-Fetch-Dest': 'empty',
  'Sec-Fetch-Mode': 'cors',
  'Sec-Fetch-Site': 'cross-site',
  'Cache-Control': 'no-cache',
  'Pragma': 'no-cache',
};
// -------------------------


// CORS configuration for our API endpoints
const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Authorization, Content-Type',
};

export default {
  /**
   * The main fetch handler for the worker.
   * @param {Request} request The incoming request from the client.
   * @returns {Response} The response to send back to the client.
   */
  async fetch(request) {
    // Handle CORS preflight "OPTIONS" requests
    if (request.method === 'OPTIONS') {
      return new Response(null, { headers: CORS_HEADERS });
    }

    const url = new URL(request.url);

    try {
      if (url.pathname === '/send-message') {
        // Client is sending a message
        return await handleSendMessage(request);
      } else if (url.pathname === '/sync-messages') {
        // Client is requesting new messages (long-poll sync)
        return await handleSyncMessages(request);
      } else {
        // Handle unknown paths
        return new Response('Not found', { status: 404, headers: CORS_HEADERS });
      }
    } catch (error) {
      console.error('Worker Error:', error.message);
      return new Response(`Server error: ${error.message}`, { status: 500, headers: CORS_HEADERS });
    }
  },
};

/**
 * Handles the /send-message endpoint.
 * Client POSTs JSON -> We PUT to Matrix API
 * @param {Request} request The client request.
 * @returns {Response}
 */
async function handleSendMessage(request) {
  if (request.method !== 'POST') {
    return new Response('Method not allowed, use POST', { status: 405, headers: CORS_HEADERS });
  }

  const authToken = request.headers.get('Authorization');
  if (!authToken) {
    return new Response('Missing Authorization header', { status: 401, headers: CORS_HEADERS });
  }

  let clientData;
  try {
    clientData = await request.json();
  } catch (error) {
    return new Response('Invalid JSON body', { status: 400, headers: CORS_HEADERS });
  }

  const { roomId, message } = clientData;
  if (!roomId || !message) {
    return new Response('Missing "roomId" or "message" in JSON body', { status: 400, headers: CORS_HEADERS });
  }

  // --- Call the real Matrix API ---
  const transactionId = `m${Date.now()}.${Math.random()}`;
  const encodedRoomId = encodeURIComponent(roomId);

  const matrixUrl = `${MATRIX_API_BASE}/_matrix/client/v3/rooms/${encodedRoomId}/send/m.room.message/${transactionId}`;

  const matrixResponse = await fetch(matrixUrl, {
    method: 'PUT',
    headers: {
      // Add all the browser-mimicking headers
      ...BROWSER_HEADERS,

      // Add the specific headers for this request
      'Authorization': authToken,
      'Content-Type': 'application/json',
      'Accept': 'application/json',
      'Origin': MATRIX_ORIGIN,
    },
    body: JSON.stringify({
      msgtype: 'm.text',
      body: message,
    }),
  });

  // Send the Matrix API's response back to the client
  return new Response(matrixResponse.body, {
    status: matrixResponse.status,
    headers: {
      ...CORS_HEADERS,
      'Content-Type': matrixResponse.headers.get('Content-Type') || 'application/json',
    }
  });
}

/**
 * Handles the /sync-messages endpoint (long-poll).
 * Client GETs -> We GET from Matrix API
 * @param {Request} request The client request.
 * @returns {Response}
 */
async function handleSyncMessages(request) {
  if (request.method !== 'GET') {
    return new Response('Method not allowed, use GET', { status: 405, headers: CORS_HEADERS });
  }

  const authToken = request.headers.get('Authorization');
  if (!authToken) {
    return new Response('Missing Authorization header', { status: 401, headers: CORS_HEADERS });
  }

  const clientUrl = new URL(request.url);
  const sinceToken = clientUrl.searchParams.get('since');

  // --- Call the real Matrix API ---
  const filter = {
    room: {
      timeline: {
        unread_thread_notifications: true,
        not_types: ["com.reddit.review_open", "com.reddit.review_close"],
        lazy_load_members: true
      },
      state: { lazy_load_members: true }
    }
  };

  const matrixParams = new URLSearchParams({
    filter: JSON.stringify(filter),
    timeout: '30000', // The 30-second long-poll
  });

  if (sinceToken) {
    matrixParams.append('since', sinceToken);
  }
  
  const matrixUrl = `${MATRIX_API_BASE}/_matrix/client/v3/sync?${matrixParams.toString()}`;

  const matrixResponse = await fetch(matrixUrl, {
    method: 'GET',
    headers: {
      // Add all the browser-mimicking headers
      ...BROWSER_HEADERS,

      // Add the specific headers for this request
      'Authorization': authToken,
      'Accept': 'application/json',
      'Origin': MATRIX_ORIGIN,
    },
  });

  // Send the Matrix API's response back to the client
  return new Response(matrixResponse.body, {
    status: matrixResponse.status,
    headers: {
      ...CORS_HEADERS,
      'Content-Type': matrixResponse.headers.get('Content-Type') || 'application/json',
    }
  });
}
