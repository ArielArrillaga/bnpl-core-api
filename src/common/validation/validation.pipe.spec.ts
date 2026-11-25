import { IsInt, IsString, Min, ValidateNested } from 'class-validator';
import { Type } from 'class-transformer';
import { AppError } from '../errors/app-error.js';
import { createValidationPipe } from './validation.pipe.js';

class AddressDto {
  @IsString()
  city!: string;
}

class SampleDto {
  @IsInt()
  @Min(1)
  amountCents!: number;

  @ValidateNested()
  @Type(() => AddressDto)
  address!: AddressDto;
}

describe('createValidationPipe', () => {
  const pipe = createValidationPipe();
  const metadata = { type: 'body', metatype: SampleDto } as const;

  it('transforms a valid body into the DTO class', async () => {
    const result: unknown = await pipe.transform(
      { amountCents: 100, address: { city: 'Caracas' } },
      metadata,
    );

    expect(result).toBeInstanceOf(SampleDto);
  });

  it('throws VALIDATION_ERROR with flattened field paths', async () => {
    const error: unknown = await pipe
      .transform({ amountCents: 0, address: { city: 42 } }, metadata)
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(AppError);
    const appError = error as AppError;
    expect(appError.code).toBe('VALIDATION_ERROR');
    expect(appError.status).toBe(400);
    expect(appError.extensions.errors).toEqual([
      {
        field: 'amountCents',
        messages: ['amountCents must not be less than 1'],
      },
      { field: 'address.city', messages: ['city must be a string'] },
    ]);
  });

  it('rejects properties that are not declared on the DTO', async () => {
    const error = (await pipe
      .transform(
        { amountCents: 1, address: { city: 'Caracas' }, isAdmin: true },
        metadata,
      )
      .catch((e: unknown) => e)) as AppError;

    expect(error.extensions.errors).toEqual([
      { field: 'isAdmin', messages: ['property isAdmin should not exist'] },
    ]);
  });
});
