import { z } from 'zod';

/** Zod schemas are the API contract: they validate input and generate the OpenAPI document. */

const Email = z.string().trim().toLowerCase().pipe(z.email().max(254));

export const PASSWORD_MIN = 10;
export const PASSWORD_MAX = 128;
const NewPassword = z
  .string()
  .min(PASSWORD_MIN, `Password must be at least ${PASSWORD_MIN} characters`)
  .max(PASSWORD_MAX)
  .refine((value) => /[A-Za-z]/.test(value) && /[0-9]/.test(value), 'Password must contain a letter and a number');

const FullName = z.string().trim().min(1).max(100);

export const RegisterBodySchema = z.object({
  email: Email,
  password: NewPassword,
  fullName: FullName,
});

export const LoginBodySchema = z.object({
  email: Email,
  // No strength rules on login: the user must be able to submit whatever they set earlier.
  password: z.string().min(1).max(PASSWORD_MAX),
});

export const UpdateProfileBodySchema = z.object({ fullName: FullName });

export const UserSchema = z
  .object({
    id: z.uuid(),
    email: z.string(),
    fullName: z.string(),
    role: z.enum(['customer', 'admin']),
    createdAt: z.string(),
  })
  .meta({ id: 'User' });

export const AuthResponseSchema = z
  .object({
    user: UserSchema,
    accessToken: z.string(),
    tokenType: z.literal('Bearer'),
    /** Access token lifetime in seconds. */
    expiresIn: z.int(),
  })
  .meta({ id: 'AuthResponse' });

// --- Addresses ---------------------------------------------------------------

const Phone = z
  .string()
  .trim()
  .regex(/^\+?[0-9]{7,15}$/, 'Phone must be 7-15 digits, optionally starting with +');
const Text = (max: number) => z.string().trim().min(1).max(max);

const AddressFields = {
  fullName: Text(100),
  phone: Phone,
  line1: Text(200),
  line2: z.string().trim().max(200).nullish(),
  city: Text(100),
  state: Text(100),
  postalCode: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9][A-Za-z0-9 -]{2,10}$/, 'Invalid postal code'),
  country: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z]{2}$/, 'Country must be a 2-letter ISO code')
    .default('IN'),
  isDefault: z.boolean().optional(),
};

export const CreateAddressBodySchema = z.object(AddressFields);

/** PATCH: any subset of fields, but at least one. */
export const UpdateAddressBodySchema = z
  .object({
    ...AddressFields,
    country: AddressFields.country.unwrap().optional(),
  })
  .partial()
  .refine((value) => Object.values(value).some((field) => field !== undefined), 'Provide at least one field to update');

export const AddressSchema = z
  .object({
    id: z.uuid(),
    fullName: z.string(),
    phone: z.string(),
    line1: z.string(),
    line2: z.string().nullable(),
    city: z.string(),
    state: z.string(),
    postalCode: z.string(),
    country: z.string(),
    isDefault: z.boolean(),
    createdAt: z.string(),
  })
  .meta({ id: 'Address' });

export const AddressIdParamsSchema = z.object({ id: z.uuid() });

export type RegisterBody = z.infer<typeof RegisterBodySchema>;
export type LoginBody = z.infer<typeof LoginBodySchema>;
export type CreateAddressBody = z.infer<typeof CreateAddressBodySchema>;
export type UpdateAddressBody = z.infer<typeof UpdateAddressBodySchema>;
export type UserDto = z.infer<typeof UserSchema>;
export type AddressDto = z.infer<typeof AddressSchema>;
