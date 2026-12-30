import type { SchemaOverview } from '@cairncms/types';
import type { Knex } from 'knex';
import type { AuthDriverOptions, User } from '../types/index.js';

export abstract class AuthDriver {
	knex: Knex;
	schema: SchemaOverview;

	constructor(options: AuthDriverOptions, _config: Record<string, any>) {
		this.knex = options.knex;
		this.schema = options.schema;
	}

	protected knownUserField(field: string | null | undefined): string | undefined {
		const fields = this.schema.collections['directus_users']?.fields;
		return field && fields && Object.hasOwn(fields, field) && fields[field]!.alias === false ? field : undefined;
	}

	/**
	 * Get user id for a given provider payload
	 *
	 * @param payload Any data that the user might've provided
	 * @throws InvalidCredentialsException
	 * @return User id of the identifier
	 */
	abstract getUserID(payload: Record<string, any>): Promise<string>;

	/**
	 * Verify user password
	 *
	 * @param user User information
	 * @param password User password
	 * @throws InvalidCredentialsException
	 */
	abstract verify(user: User, password?: string): Promise<void>;

	/**
	 * Check with the (external) provider if the user is allowed entry to CairnCMS
	 *
	 * @param _user User information
	 * @param _payload Any data that the user might've provided
	 * @throws InvalidCredentialsException
	 * @returns Data to be stored with the session
	 */
	async login(_user: User, _payload: Record<string, any>): Promise<void> {
		return;
	}

	/**
	 * Handle user session refresh
	 *
	 * @param _user User information
	 * @throws InvalidCredentialsException
	 */
	async refresh(_user: User): Promise<void> {
		return;
	}

	/**
	 * Handle user session termination
	 *
	 * @param _user User information
	 */
	async logout(_user: User): Promise<void> {
		return;
	}
}
