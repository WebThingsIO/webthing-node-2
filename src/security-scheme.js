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
    throw new TypeError(
      `No middleware is implemented for the "${this.description.scheme}" security scheme`,
    );
  }
}

export default SecurityScheme;
