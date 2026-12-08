/**
 * Implementation of SecurityScheme from WoT Thing Description.
 *
 * https://www.w3.org/TR/wot-thing-description/#securityscheme
 */
class SecurityScheme {
  /**
   * @param {import('./types.js').SecuritySchemeDescription} description
   */
  constructor(description) {
    this.description = description;
  }

  /**
   * Create middleware for this security scheme.
   *
   * @returns {import('express').RequestHandler}
   */
  createMiddleware() {
    if (this.description.scheme !== 'nosec') {
      throw new TypeError(
        `No middleware is implemented for the "${this.description.scheme}" security scheme`,
      );
    }
    return (_request, _response, next) => {
      next();
    };
  }
}

export default SecurityScheme;
