import { timingSafeEqual } from 'node:crypto';
import SecurityScheme from './security-scheme.js';

/**
 * @typedef {{
 *   username: string,
 *   password: string
 * }} BasicAuthenticationOptions
 */

class BasicSecurityScheme extends SecurityScheme {
  /**
   * Implementation of BasicSecurityScheme from WoT Thing Description.
   *
   * https://www.w3.org/TR/wot-thing-description/#basicsecurityscheme
   *
   * @param {import('./types.js').SecuritySchemeDescription} description
   * @param {BasicAuthenticationOptions|undefined} options
   */
  constructor(description, options) {
    super(description);

    if (description.scheme !== 'basic') {
      throw new TypeError('BasicSecurityScheme requires the "basic" scheme');
    }
    if (!options) {
      throw new TypeError(
        'Basic authentication options are required for basic security',
      );
    }
    if (
      typeof options.username !== 'string' ||
      options.username.length === 0 ||
      options.username.includes(':') ||
      typeof options.password !== 'string'
    ) {
      throw new TypeError(
        'Basic authentication options must include a valid username and password',
      );
    }

    this.credentials = Buffer.from(
      `${options.username}:${options.password}`,
      'utf8',
    );
  }

  /**
   * Create middleware that authenticates HTTP Basic credentials.
   *
   * @returns {import('express').RequestHandler}
   */
  createMiddleware() {
    return (request, response, next) => {
      const authorization = request.get('authorization');
      const match = authorization?.match(/^Basic\s+([A-Za-z0-9+/]+={0,2})$/i);
      if (!match) {
        response.set('WWW-Authenticate', 'Basic').status(401).send();
        return;
      }

      const suppliedCredentials = Buffer.from(match[1], 'base64');
      if (suppliedCredentials.toString('base64') !== match[1]) {
        response.set('WWW-Authenticate', 'Basic').status(401).send();
        return;
      }

      const sameLength = suppliedCredentials.length === this.credentials.length;
      const matches = timingSafeEqual(
        this.credentials,
        sameLength ? suppliedCredentials : this.credentials,
      );
      if (!sameLength || !matches) {
        response.set('WWW-Authenticate', 'Basic').status(401).send();
        return;
      }

      next();
    };
  }
}

export default BasicSecurityScheme;
