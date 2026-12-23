import * as api from "./base";
import type { User } from "./models";

export interface AuthOptions {
	type: string;
	secret: string;
}

export interface PasskeyOptions {
	challengeToken: string;
	credential: string;
	friendlyName?: string;
}

export interface NewUser {
	name: string;
	nickname: string;
	email: string;
	isDisabled?: boolean;
	auth?: AuthOptions;
	passkey?: PasskeyOptions;
	roles?: string[];
}

export async function createUser(item: NewUser, noAuth?: boolean): Promise<User> {
	return await api.post({
		url: "/users",
		data: item,
		noAuth,
	});
}
