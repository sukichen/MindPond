import {once} from 'node:events';
import {createNetworkMcpApp} from '../../src/integrations/network-server.js';

type Args = Parameters<typeof createNetworkMcpApp>;
export type TestGateway = Awaited<ReturnType<typeof testGateway>>;

/** Pin the real loopback listener once. Let the production shutdown drain its own sessions. */
export async function testGateway(graph: Args[0], options: Omit<Args[1], 'allowedHosts'>, parent?: ReturnType<typeof createNetworkMcpApp>['app']) {
  const allowedHosts = ['127.0.0.1'];
  const gateway = createNetworkMcpApp(graph, {...options, allowedHosts});
  const app = parent ? parent.use(gateway.app) : gateway.app;
  const server = app.listen(0, '127.0.0.1');
  const close = () => gateway.close(server);
  try {
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing loopback port');
    const {port} = address;
    allowedHosts[0] = '127.0.0.1:' + port;
    return {base: 'http://' + allowedHosts[0], port, close};
  } catch (error) {
    await close();
    throw error;
  }
}
