// Free-text note attached to an access-list rule. UI-only: it is never rendered into nginx config.
const COMMENT_MAX = 255;

/**
 * Collapse line breaks/tabs to spaces, trim, and cap the length.
 * Anything that isn't a string becomes an empty comment.
 *
 * @param   {*} value
 * @returns {String}
 */
const cleanComment = (value) =>
	typeof value === "string"
		? value
				.replace(/[\r\n\t]+/g, " ")
				.trim()
				.slice(0, COMMENT_MAX)
		: "";

export { COMMENT_MAX, cleanComment };
