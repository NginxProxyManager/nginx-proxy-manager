import { PlusSetting } from "../models/plus.js";

/**
 * Tiny key/value store for NPM Plus feature settings. Values are JSON objects
 * that are always merged over their defaults, so new keys can be added later
 * without a migration.
 */
const internalPlusSetting = {
	/**
	 * @param   {String} id
	 * @param   {Object} defaults
	 * @returns {Promise<Object>}
	 */
	get: async (id, defaults = {}) => {
		const row = await PlusSetting.query().findById(id);
		return { ...defaults, ...(row?.value || {}) };
	},

	/**
	 * @param   {String} id
	 * @param   {Object} value
	 * @returns {Promise<Object>}
	 */
	set: async (id, value) => {
		const existing = await PlusSetting.query().findById(id);
		if (existing) {
			await PlusSetting.query().patch({ value }).where("id", id);
		} else {
			await PlusSetting.query().insert({ id, value });
		}
		return value;
	},
};

export default internalPlusSetting;
