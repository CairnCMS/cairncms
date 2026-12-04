import Joi from 'joi';

const positionSchema = Joi.number().integer().required();

export function integerPosition(value: unknown): number | null {
	const { value: position, error } = positionSchema.validate(value);
	return error ? null : position;
}
