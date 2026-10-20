// The local sites integration test's Node site (local sites design §12): answers on the HOST and PORT the core gives it.
import http from 'node:http';

http
  .createServer((request, response) => {
    console.log(`${request.method} ${request.url}`);
    response.end('node ok');
  })
  .listen(Number(process.env.PORT), process.env.HOST);
