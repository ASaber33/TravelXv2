const handleRequest = require('../server');

module.exports = function handler(request, response) {
    const pathValue = request.query && request.query.path;
    const pathParts = Array.isArray(pathValue) ? pathValue : [pathValue];
    const endpoint = pathParts.filter(Boolean).join('/').replace(/^\/+/, '');
    const segments = endpoint.split('/').filter(Boolean);

    if (!segments.length || segments.some(segment => segment === '.' || segment === '..')) {
        response.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
        response.end(JSON.stringify({ error: 'Invalid API path.' }));
        return;
    }

    const originalUrl = new URL(request.url, 'http://vercel.internal');
    originalUrl.searchParams.delete('path');
    request.url = `/api/${segments.join('/')}${originalUrl.searchParams.size ? `?${originalUrl.searchParams}` : ''}`;

    return handleRequest(request, response);
};
