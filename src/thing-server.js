import express from 'express';
import { createServer } from 'node:https';
import { createLocalJWKSet, createRemoteJWKSet, errors, jwtVerify } from 'jose';

/** @typedef {import('./thing.js').default} Thing */
/** @typedef {express.Request} Request */
/** @typedef {express.Response} Response */
/** @typedef {import('node:https').ServerOptions} HttpsServerOptions */
/** @typedef {import('jose').JSONWebKeySet} JSONWebKeySet */
const publicKeyJWTAlgorithms = new Set([
  'ES256',
  'ES384',
  'ES512',
  'EdDSA',
  'Ed25519',
  'PS256',
  'PS384',
  'PS512',
  'RS256',
  'RS384',
  'RS512',
]);

/**
 * @typedef {{
 *   issuer: string|Array<string>,
 *   audience: string|Array<string>,
 *   jwks?: JSONWebKeySet,
 *   jwksUri?: string|URL
 * }} JWTVerificationOptions
 */
/**
 * @typedef {{
 *   tls?: HttpsServerOptions,
 *   domain?: string,
 *   jwt?: JWTVerificationOptions
 * }} ThingServerOptions
 */

class JWTKeySourceError extends Error {
  /**
   * @param {unknown} cause
   */
  constructor(cause) {
    super('Failed to resolve a JWT verification key', { cause });
  }
}

/**
 * @param {JWTVerificationOptions} options
 * @param {string} algorithm
 * @returns {(token: string) => Promise<void>}
 */
function createJWTVerifier(options, algorithm) {
  /** @param {string|Array<string>} value */
  const isNonEmptyValue = (value) =>
    typeof value === 'string'
      ? value.trim().length > 0
      : Array.isArray(value) &&
        value.length > 0 &&
        value.every(
          (item) => typeof item === 'string' && item.trim().length > 0,
        );
  if (!isNonEmptyValue(options.issuer) || !isNonEmptyValue(options.audience)) {
    throw new TypeError('JWT options must include an issuer and audience');
  }
  if (!options.jwks && !options.jwksUri) {
    throw new TypeError('JWT options must include a JWKS or JWKS URI');
  }
  if (
    options.jwks &&
    (!Array.isArray(options.jwks.keys) || options.jwks.keys.length === 0)
  ) {
    throw new TypeError('Static JWKS must include a non-empty keys array');
  }
  if (options.jwks?.keys.some((key) => !key || typeof key !== 'object')) {
    throw new TypeError('Static JWKS must contain public JWK objects');
  }
  if (
    options.jwks?.keys.some(
      (key) =>
        key.kty === 'oct' ||
        'd' in key ||
        'p' in key ||
        'q' in key ||
        'dp' in key ||
        'dq' in key ||
        'qi' in key ||
        'oth' in key ||
        'k' in key,
    )
  ) {
    throw new TypeError('Static JWKS must contain public asymmetric keys');
  }

  const localKeySet = options.jwks
    ? createLocalJWKSet(options.jwks)
    : undefined;
  const jwksUrl = options.jwksUri
    ? options.jwksUri instanceof URL
      ? options.jwksUri
      : new URL(options.jwksUri)
    : undefined;
  if (
    jwksUrl &&
    jwksUrl.protocol !== 'https:' &&
    !['localhost', '127.0.0.1', '[::1]'].includes(jwksUrl.hostname)
  ) {
    throw new TypeError('Remote JWKS URLs must use HTTPS');
  }
  if (jwksUrl && (jwksUrl.username || jwksUrl.password)) {
    throw new TypeError('Remote JWKS URLs must not contain credentials');
  }
  const remoteKeySet = jwksUrl ? createRemoteJWKSet(jwksUrl) : undefined;

  /**
   * @param {import('jose').JWTHeaderParameters} protectedHeader
   * @param {import('jose').FlattenedJWSInput} token
   */
  const getKey = async (protectedHeader, token) => {
    if (localKeySet) {
      try {
        return await localKeySet(protectedHeader, token);
      } catch (error) {
        if (error instanceof errors.JWKSNoMatchingKey && remoteKeySet) {
          // A static key miss can be satisfied by the remote JWKS.
        } else if (error instanceof errors.JWKSNoMatchingKey) {
          throw error;
        } else {
          throw new JWTKeySourceError(error);
        }
      }
    }
    if (remoteKeySet) {
      try {
        return await remoteKeySet(protectedHeader, token);
      } catch (error) {
        if (error instanceof errors.JWKSNoMatchingKey) {
          throw error;
        }
        throw new JWTKeySourceError(error);
      }
    }
    throw new errors.JWKSNoMatchingKey();
  };

  const verifyOptions = {
    issuer: options.issuer,
    audience: options.audience,
    requiredClaims: ['exp'],
    algorithms: [algorithm],
  };

  return async (token) => {
    await jwtVerify(token, getKey, verifyOptions);
  };
}

class ThingServer {
  /** @type {((token: string) => Promise<void>)|undefined} */
  #verifyJWT;

  /**
   * Construct the Thing Server.
   *
   * @param {Thing} thing The Thing to serve.
   * @param {ThingServerOptions} [options] Optional TLS, public domain and JWT settings.
   */
  constructor(thing, options = {}) {
    this.thing = thing;
    this.tlsOptions = options.tls;
    this.domain = options.domain;
    const securityNames = Array.isArray(thing.security)
      ? thing.security
      : [thing.security];
    if (securityNames.length !== 1) {
      throw new TypeError(
        'ThingServer supports one top-level security scheme at a time',
      );
    }
    const securityScheme = thing.securityDefinitions[securityNames[0]];
    if (!securityScheme) {
      throw new TypeError(
        `Thing security scheme "${securityNames[0]}" is not defined`,
      );
    }

    this.#verifyJWT = undefined;
    if (securityScheme.scheme === 'bearer') {
      if (securityScheme.format && securityScheme.format !== 'jwt') {
        throw new TypeError('ThingServer only supports bearer JWT tokens');
      }
      if (securityScheme.in && securityScheme.in !== 'header') {
        throw new TypeError(
          'ThingServer bearer JWTs must be provided in the Authorization header',
        );
      }
      if (
        securityScheme.name &&
        securityScheme.name.toLowerCase() !== 'authorization'
      ) {
        throw new TypeError(
          'ThingServer bearer JWTs must use the Authorization header',
        );
      }
      if (!options.jwt) {
        throw new TypeError(
          'JWT verification options are required for bearer security',
        );
      }
      const algorithm = securityScheme.alg ?? 'ES256';
      if (!publicKeyJWTAlgorithms.has(algorithm)) {
        throw new TypeError(
          'ThingServer only supports signed JWTs using asymmetric algorithms',
        );
      }
      this.#verifyJWT = createJWTVerifier(options.jwt, algorithm);
    } else if (securityScheme.scheme === 'nosec') {
      if (options.jwt) {
        throw new TypeError(
          'JWT verification options require a bearer security scheme',
        );
      }
    } else {
      throw new TypeError(
        `ThingServer does not support the "${securityScheme.scheme}" security scheme`,
      );
    }

    if (
      this.tlsOptions &&
      !this.tlsOptions.pfx &&
      !(this.tlsOptions.key && this.tlsOptions.cert)
    ) {
      throw new TypeError(
        'TLS options must include a private key and certificate or a PFX bundle',
      );
    }
    this.app = express();
    /** @type {import('node:net').Server | null} */
    this.server = null;

    this.app.get(
      '/',
      /**
       * Get Thing Description
       *
       * @param {Request} request
       * @param {Response} response
       */
      (request, response) => {
        const host = this.domain ?? request.headers.host;
        const protocol = request.secure ? 'https' : 'http';
        response.json(this.thing.getThingDescription(host, protocol));
      },
    );

    if (this.#verifyJWT) {
      const verifyJWT = this.#verifyJWT;
      this.app.use(
        /**
         * Authenticate requests to Thing interaction endpoints.
         *
         * @param {Request} request
         * @param {Response} response
         * @param {import('express').NextFunction} next
         */
        async (request, response, next) => {
          const authorization = request.get('authorization');
          const match = authorization?.match(/^Bearer\s+(\S+)$/i);
          if (!match) {
            response.set('WWW-Authenticate', 'Bearer').status(401).send();
            return;
          }

          try {
            await verifyJWT(match[1]);
          } catch (error) {
            if (error instanceof JWTKeySourceError) {
              console.error('Error verifying bearer JWT:', error.cause);
              response.status(503).send();
              return;
            }
            if (
              error instanceof errors.JOSEError &&
              !(error instanceof errors.JWKSTimeout)
            ) {
              response.set('WWW-Authenticate', 'Bearer').status(401).send();
              return;
            }
            console.error('Error verifying bearer JWT:', error);
            response.status(503).send();
            return;
          }
          next();
        },
      );
    }

    // Parse request bodies only after authenticating protected requests.
    this.app.use(express.json({ strict: false }));

    this.app.get(
      '/properties/:name',
      /**
       * Read or Observe Property
       *
       * @param {Request} request
       * @param {Response} response
       */
      async (request, response) => {
        // Make sure name is a string since param can also be array
        const name = Array.isArray(request.params.name)
          ? request.params.name[0]
          : request.params.name;

        const requestedEventStream =
          request.accepts('text/event-stream') &&
          !request.accepts('application/json');

        if (requestedEventStream) {
          const property = this.thing.properties.get(name);
          if (!property) {
            response.status(404).send();
            return;
          } else if (
            property.writeOnly === true ||
            property.observable !== true
          ) {
            response.status(406).send();
            return;
          }

          response.status(200);
          response.set({
            'Content-Type': 'text/event-stream',
            'Cache-Control': 'no-cache',
            Connection: 'keep-alive',
          });

          /**
           * @param {string} changedName The name of the Property that changed.
           * @param {any} value The new value of the changed Property.
           * @param {string} eventId Event ID in date-time format.
           */
          const onPropertyChanged = (changedName, value, eventId) => {
            if (changedName !== name || response.writableEnded) {
              return;
            }
            response.write(
              `event: ${name}\ndata: ${JSON.stringify(value)}\nid: ${eventId}\n\n`,
            );
          };

          this.thing.on('propertyChanged', onPropertyChanged);
          response.on('close', () => {
            this.thing.off('propertyChanged', onPropertyChanged);
          });
          response.flushHeaders();
          return;
        }

        let value;
        try {
          value = await this.thing.readProperty(name);
        } catch (error) {
          const errorMessage =
            error instanceof Error ? error.message : 'InternalError';
          switch (errorMessage) {
            case 'NotFoundError':
              response.status(404).send();
              break;
            case 'InternalError':
              response.status(500).send();
              break;
            default:
              response.status(500).send();
          }
          return;
        }
        response.status(200).json(value);
      },
    );

    this.app.put(
      '/properties/:name',
      /**
       * Write Property
       *
       * @param {Request} request
       * @param {Response} response
       */
      async (request, response) => {
        // Make sure name is a string since param can also be array
        const name = Array.isArray(request.params.name)
          ? request.params.name[0]
          : request.params.name;
        const value = request.body;
        try {
          await this.thing.writeProperty(name, value);
        } catch (error) {
          const errorMessage =
            error instanceof Error ? error.message : 'InternalError';
          switch (errorMessage) {
            case 'NotFoundError':
              response.status(404).send();
              break;
            case 'BadRequest':
              response.status(400).send();
              break;
            case 'InternalError':
              response.status(500).send();
              break;
            default:
              response.status(500).send();
          }
          return;
        }
        response.status(204).send();
      },
    );

    this.app.get(
      '/properties',
      /**
       * Read All Properties
       *
       * @param {Request} request
       * @param {Response} response
       */
      async (request, response) => {
        const requestedEventStream =
          request.accepts('text/event-stream') &&
          !request.accepts('application/json');

        if (requestedEventStream) {
          if (this.thing.properties.size === 0) {
            response.status(404).send();
            return;
          }

          const observableProperties = new Set(
            [...this.thing.properties]
              .filter(
                ([, property]) =>
                  property.observable === true && property.writeOnly !== true,
              )
              .map(([name]) => name),
          );
          if (observableProperties.size === 0) {
            response.status(406).send();
            return;
          }

          response.status(200);
          response.set({
            'Content-Type': 'text/event-stream',
            'Cache-Control': 'no-cache',
            Connection: 'keep-alive',
          });

          /**
           * @param {string} name The name of the Property that changed.
           * @param {any} value The new value of the changed Property.
           * @param {string} eventId Event ID in date-time format.
           */
          const onPropertyChanged = (name, value, eventId) => {
            if (!observableProperties.has(name) || response.writableEnded) {
              return;
            }
            response.write(
              `event: ${name}\ndata: ${JSON.stringify(value)}\nid: ${eventId}\n\n`,
            );
          };

          this.thing.on('propertyChanged', onPropertyChanged);
          response.on('close', () => {
            this.thing.off('propertyChanged', onPropertyChanged);
          });
          response.flushHeaders();
          return;
        }

        if (this.thing.properties.size === 0) {
          response.status(404).send();
          return;
        }
        try {
          const values = await this.thing.readAllProperties();
          response.status(200).json(values);
        } catch {
          response.status(500).send();
        }
      },
    );

    this.app.put(
      '/properties',
      /**
       * Write Multiple Properties
       *
       * @param {Request} request
       * @param {Response} response
       */
      async (request, response) => {
        try {
          await this.thing.writeMultipleProperties(request.body);
        } catch (error) {
          const errorMessage =
            error instanceof Error ? error.message : 'InternalError';
          switch (errorMessage) {
            case 'NotFoundError':
              response.status(404).send();
              break;
            case 'BadRequest':
              response.status(400).send();
              break;
            case 'InternalError':
              response.status(500).send();
              break;
            default:
              response.status(500).send();
          }
          return;
        }
        response.status(204).send();
      },
    );

    this.app.post(
      '/actions/:name',
      /**
       * Invoke Action
       *
       * @param {Request} request
       * @param {Response} response
       */
      async (request, response) => {
        // Make sure name is a string since param can also be array
        const name = Array.isArray(request.params.name)
          ? request.params.name[0]
          : request.params.name;
        const input = request.body;
        const action = this.thing.actions.get(name);

        if (action?.synchronous === true) {
          // Synchronous action
          let output;
          try {
            output = await this.thing.invokeAction(name, input);
          } catch (error) {
            const errorMessage =
              error instanceof Error ? error.message : 'InternalError';
            switch (errorMessage) {
              case 'NotFoundError':
                response.status(404).send();
                break;
              case 'BadRequest':
                response.status(400).send();
                break;
              case 'InternalError':
                response.status(500).send();
                break;
              default:
                response.status(500).send();
            }
            return;
          }
          if (output != undefined) {
            response.status(200).send(output);
          } else {
            response.status(204).send();
          }
        } else {
          // Asynchronous action
          let actionStatus;
          try {
            actionStatus = this.thing.invokeActionAsync(name, input);
          } catch (error) {
            const errorMessage =
              error instanceof Error ? error.message : 'InternalError';
            switch (errorMessage) {
              case 'NotFoundError':
                response.status(404).send();
                break;
              case 'BadRequest':
                response.status(400).send();
                break;
              case 'InternalError':
                response.status(500).send();
                break;
              default:
                response.status(500).send();
            }
            return;
          }
          response.location(actionStatus.href).status(201).json(actionStatus);
          return;
        }
      },
    );

    this.app.get(
      '/actions/:name/:actionID',
      /**
       * Query Action
       *
       * @param {Request} request
       * @param {Response} response
       */
      (request, response) => {
        const name = Array.isArray(request.params.name)
          ? request.params.name[0]
          : request.params.name;
        const actionID = Array.isArray(request.params.actionID)
          ? request.params.actionID[0]
          : request.params.actionID;
        try {
          const actionStatus = this.thing.queryAction(name, actionID);
          response.status(200).json(actionStatus);
        } catch (error) {
          const errorMessage =
            error instanceof Error ? error.message : 'InternalError';
          if (errorMessage === 'NotFoundError') {
            response.status(404).send();
          } else {
            response.status(500).send();
          }
          return;
        }
      },
    );

    this.app.delete(
      '/actions/:name/:actionID',
      /**
       * Cancel Action
       *
       * @param {Request} request
       * @param {Response} response
       */
      (request, response) => {
        const name = Array.isArray(request.params.name)
          ? request.params.name[0]
          : request.params.name;
        const actionID = Array.isArray(request.params.actionID)
          ? request.params.actionID[0]
          : request.params.actionID;
        try {
          this.thing.cancelAction(name, actionID);
        } catch (error) {
          const errorMessage =
            error instanceof Error ? error.message : 'InternalError';
          switch (errorMessage) {
            case 'NotFoundError':
              response.status(404).send();
              break;
            case 'ConflictError':
              response.status(409).send();
              break;
            default:
              response.status(500).send();
          }
          return;
        }
        response.status(204).send();
      },
    );

    this.app.get(
      '/actions',
      /**
       * Query All Actions
       *
       * @param {Request} _request
       * @param {Response} response
       */
      (_request, response) => {
        if (this.thing.actions.size === 0) {
          response.status(404).send();
          return;
        }
        response.status(200).json(this.thing.queryAllActions());
      },
    );

    this.app.get(
      '/events/:name',
      /**
       * Subscribe to an Event
       *
       * @param {Request} request
       * @param {Response} response
       */
      (request, response) => {
        const name = Array.isArray(request.params.name)
          ? request.params.name[0]
          : request.params.name;
        if (!this.thing.events.has(name)) {
          response.status(404).send();
          return;
        }
        if (!request.accepts('text/event-stream')) {
          response.status(406).send();
          return;
        }

        response.status(200);
        response.set({
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-cache',
          Connection: 'keep-alive',
        });

        /**
         * @param {string} eventName The name of the Event that occurred.
         * @param {any} data The event data.
         * @param {string} eventId Event ID in date-time format.
         */
        const onEventEmitted = (eventName, data, eventId) => {
          if (eventName !== name || response.writableEnded) {
            return;
          }
          const dataLine =
            data === undefined ? '' : `data: ${JSON.stringify(data)}\n`;
          response.write(`event: ${name}\n${dataLine}id: ${eventId}\n\n`);
        };

        this.thing.on('eventEmitted', onEventEmitted);
        response.on('close', () => {
          this.thing.off('eventEmitted', onEventEmitted);
        });
        response.flushHeaders();
      },
    );

    this.app.get(
      '/events',
      /**
       * Subscribe to all Events
       *
       * @param {Request} request
       * @param {Response} response
       */
      (request, response) => {
        if (this.thing.events.size === 0) {
          response.status(404).send();
          return;
        }
        if (!request.accepts('text/event-stream')) {
          response.status(406).send();
          return;
        }

        response.status(200);
        response.set({
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-cache',
          Connection: 'keep-alive',
        });

        /**
         * @param {string} eventName The name of the Event that occurred.
         * @param {any} data The event data.
         * @param {string} eventId Event ID in date-time format.
         */
        const onEventEmitted = (eventName, data, eventId) => {
          if (response.writableEnded) {
            return;
          }
          const dataLine =
            data === undefined ? '' : `data: ${JSON.stringify(data)}\n`;
          response.write(`event: ${eventName}\n${dataLine}id: ${eventId}\n\n`);
        };

        this.thing.on('eventEmitted', onEventEmitted);
        response.on('close', () => {
          this.thing.off('eventEmitted', onEventEmitted);
        });
        response.flushHeaders();
      },
    );
  }

  /**
   * Start the Thing Server.
   *
   * @param {number} port The TCP port number to listen on.
   */
  start(port) {
    const onListening = () => {
      const protocol = this.tlsOptions ? 'HTTPS' : 'HTTP';
      console.log(`Web Thing being served over ${protocol} on port ${port}`);
    };
    if (this.tlsOptions) {
      this.server = createServer(this.tlsOptions, this.app).listen(
        port,
        onListening,
      );
    } else {
      this.server = this.app.listen(port, onListening);
    }
  }

  /**
   * Stop the Thing Server.
   */
  stop() {
    if (this.server) {
      this.server.close();
    }
  }
}

export default ThingServer;
