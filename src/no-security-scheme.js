import SecurityScheme from './security-scheme.js';

/**
 * Implementation of NoSecurityScheme from WoT Thing Description.
 *
 * https://www.w3.org/TR/wot-thing-description/#nosecurityscheme
 */
class NoSecurityScheme extends SecurityScheme {
  /**
   * @param {import('./types.js').SecuritySchemeDescription} description
   */
  constructor(description) {
    super(description);

    if (description.scheme !== 'nosec') {
      throw new TypeError('NoSecurityScheme requires the "nosec" scheme');
    }
  }

  /**
   * Create middleware that allows unauthenticated requests.
   *
   * @returns {import('express').RequestHandler}
   */
  createMiddleware() {
    return (_request, _response, next) => {
      next();
    };
  }
}

export default NoSecurityScheme;
