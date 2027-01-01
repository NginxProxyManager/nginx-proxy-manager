import * as initial from "../migrations/20180618015850_initial.js";
import * as websockets from "../migrations/20180929054513_websockets.js";
import * as forwardHost from "../migrations/20181019052346_forward_host.js";
import * as http2Support from "../migrations/20181113041458_http2_support.js";
import * as forwardScheme from "../migrations/20181213013211_forward_scheme.js";
import * as disabled from "../migrations/20190104035154_disabled.js";
import * as customlocations from "../migrations/20190215115310_customlocations.js";
import * as hsts from "../migrations/20190218060101_hsts.js";
import * as settings from "../migrations/20190227065017_settings.js";
import * as accessListClient from "../migrations/20200410143839_access_list_client.js";
import * as accessListClientFix from "../migrations/20200410143840_access_list_client_fix.js";
import * as passAuth from "../migrations/20201014143841_pass_auth.js";
import * as redirectionScheme from "../migrations/20210210154702_redirection_scheme.js";
import * as redirectionStatusCode from "../migrations/20210210154703_redirection_status_code.js";
import * as streamDomain from "../migrations/20210423103500_stream_domain.js";
import * as regenerateDefaultHost from "../migrations/20211108145214_regenerate_default_host.js";
import * as streamSsl from "../migrations/20240427161436_stream_ssl.js";
import * as redirectAutoScheme from "../migrations/20251111090000_redirect_auto_scheme.js";
import * as trustForwardedProto from "../migrations/20260131163528_trust_forwarded_proto.js";
import * as userPermissionMeta from "../migrations/20260906220000_user_permission_meta.js";

/**
 * Every migration by its file name, in the order that they run in. Knex stores these names in the database, so
 * they can't change. The production binary has no migrations directory for Knex to list, so add new ones here.
 */
const migrations = new Map([
	["20180618015850_initial.js", initial],
	["20180929054513_websockets.js", websockets],
	["20181019052346_forward_host.js", forwardHost],
	["20181113041458_http2_support.js", http2Support],
	["20181213013211_forward_scheme.js", forwardScheme],
	["20190104035154_disabled.js", disabled],
	["20190215115310_customlocations.js", customlocations],
	["20190218060101_hsts.js", hsts],
	["20190227065017_settings.js", settings],
	["20200410143839_access_list_client.js", accessListClient],
	["20200410143840_access_list_client_fix.js", accessListClientFix],
	["20201014143841_pass_auth.js", passAuth],
	["20210210154702_redirection_scheme.js", redirectionScheme],
	["20210210154703_redirection_status_code.js", redirectionStatusCode],
	["20210423103500_stream_domain.js", streamDomain],
	["20211108145214_regenerate_default_host.js", regenerateDefaultHost],
	["20240427161436_stream_ssl.js", streamSsl],
	["20251111090000_redirect_auto_scheme.js", redirectAutoScheme],
	["20260131163528_trust_forwarded_proto.js", trustForwardedProto],
	["20260906220000_user_permission_meta.js", userPermissionMeta],
]);

/**
 * @see https://knexjs.org/guide/migrations.html#custom-migration-sources
 */
const migrationSource = {
	getMigrations: async () => [...migrations.keys()],
	getMigrationName: (name) => name,
	getMigration: async (name) => migrations.get(name),
};

export default migrationSource;
