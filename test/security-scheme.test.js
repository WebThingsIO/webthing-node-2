import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import Thing from '../src/thing.js';
import ThingServer from '../src/thing-server.js';
import NoSecurityScheme from '../src/no-security-scheme.js';
import SecurityScheme from '../src/security-scheme.js';

function createBasicThing() {
  const thing = new Thing({
    title: 'Protected Thing',
    securityDefinitions: {
      basic_sc: { scheme: 'basic' },
    },
    security: 'basic_sc',
    properties: {
      status: { type: 'string' },
    },
  });
  thing.setPropertyReadHandler('status', async () => 'ready');
  return thing;
}

async function listen(server) {
  const httpServer = server.app.listen(0, '127.0.0.1');
  server.server = httpServer;
  await once(httpServer, 'listening');
  const address = httpServer.address();
  assert.ok(address && typeof address !== 'string');
  return `http://127.0.0.1:${address.port}`;
}

async function closeServer(server) {
  if (server.server) {
    await new Promise((resolve, reject) => {
      server.server.close((error) => {
        if (error) {
          reject(error);
        } else {
          resolve();
        }
      });
    });
  }
}

describe('Basic security', () => {
  it('authenticates interactions without exposing credentials in the TD', async () => {
    const server = new ThingServer(createBasicThing(), {
      basic: { username: 'device', password: 'secret' },
    });

    try {
      const baseUrl = await listen(server);
      const descriptionResponse = await fetch(`${baseUrl}/`);
      assert.equal(descriptionResponse.status, 200);
      assert.deepEqual((await descriptionResponse.json()).securityDefinitions, {
        basic_sc: { scheme: 'basic' },
      });

      const missingCredentialsResponse = await fetch(
        `${baseUrl}/properties/status`,
      );
      assert.equal(missingCredentialsResponse.status, 401);
      assert.equal(
        missingCredentialsResponse.headers.get('www-authenticate'),
        'Basic',
      );

      const invalidCredentialsResponse = await fetch(
        `${baseUrl}/properties/status`,
        {
          headers: {
            Authorization: `Basic ${Buffer.from('device:wrong').toString('base64')}`,
          },
        },
      );
      assert.equal(invalidCredentialsResponse.status, 401);

      const validCredentialsResponse = await fetch(
        `${baseUrl}/properties/status`,
        {
          headers: {
            Authorization: `Basic ${Buffer.from('device:secret').toString('base64')}`,
          },
        },
      );
      assert.equal(validCredentialsResponse.status, 200);
      assert.equal(await validCredentialsResponse.json(), 'ready');
    } finally {
      await closeServer(server);
    }
  });

  it('requires valid Basic authentication options', () => {
    assert.throws(() => new ThingServer(createBasicThing()), {
      name: 'TypeError',
      message: 'Basic authentication options are required for basic security',
    });
    assert.throws(
      () =>
        new ThingServer(createBasicThing(), {
          basic: { username: 'invalid:name', password: 'secret' },
        }),
      {
        name: 'TypeError',
        message:
          'Basic authentication options must include a valid username and password',
      },
    );
  });
});

describe('SecurityScheme', () => {
  it('requires subclasses to implement middleware', () => {
    const scheme = new SecurityScheme({ scheme: 'basic' });

    assert.throws(
      () => scheme.createMiddleware(),
      new TypeError(
        'No middleware is implemented for the "basic" security scheme',
      ),
    );
  });
});

describe('NoSecurityScheme', () => {
  it('allows requests to continue', () => {
    const scheme = new NoSecurityScheme({ scheme: 'nosec' });
    let continued = false;

    scheme.createMiddleware()({}, {}, () => {
      continued = true;
    });

    assert.equal(continued, true);
  });

  it('rejects descriptions for other security schemes', () => {
    assert.throws(
      () => new NoSecurityScheme({ scheme: 'basic' }),
      new TypeError('NoSecurityScheme requires the "nosec" scheme'),
    );
  });
});
