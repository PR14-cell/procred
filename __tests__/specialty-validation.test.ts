import { describe, expect, it } from 'vitest';
import { addSpecialtySchema, linkLocationSchema } from '@/lib/validation/provider';

describe('add specialty validation', () => {
  it('accepts a taxonomy-directory specialty', () => {
    expect(addSpecialtySchema.parse({ taxonomyCode: '207Q00000X' })).toMatchObject({
      taxonomyCode: '207Q00000X',
      isPrimary: false,
    });
  });

  it('accepts and trims a manually entered specialty name', () => {
    expect(addSpecialtySchema.parse({ specialtyName: '  Sleep Medicine  ' })).toMatchObject({
      specialtyName: 'Sleep Medicine',
      isPrimary: false,
    });
  });

  it('requires exactly one specialty entry method', () => {
    expect(() => addSpecialtySchema.parse({})).toThrow();
    expect(() => addSpecialtySchema.parse({
      taxonomyCode: '207Q00000X',
      specialtyName: 'Family Medicine',
    })).toThrow();
  });

  it('rejects blank and overlong manual names', () => {
    expect(() => addSpecialtySchema.parse({ specialtyName: '   ' })).toThrow();
    expect(() => addSpecialtySchema.parse({ specialtyName: 'x'.repeat(256) })).toThrow();
  });
});

describe('provider location validation', () => {
  it('accepts linking an existing location', () => {
    expect(linkLocationSchema.parse({
      locationId: '00000000-0000-4000-8000-000000000001',
    })).toMatchObject({
      locationId: '00000000-0000-4000-8000-000000000001',
      isPrimary: false,
    });
  });

  it('accepts a manually entered location and normalizes its state', () => {
    expect(linkLocationSchema.parse({
      newLocation: {
        name: 'Main Clinic',
        address1: '100 Main Street',
        city: 'Austin',
        state: 'tx',
        zipCode: '78701',
      },
    })).toMatchObject({
      newLocation: {
        name: 'Main Clinic',
        state: 'TX',
      },
      isPrimary: false,
    });
  });

  it('requires exactly one location entry method', () => {
    expect(() => linkLocationSchema.parse({ isPrimary: false })).toThrow();
    expect(() => linkLocationSchema.parse({
      locationId: '00000000-0000-4000-8000-000000000001',
      newLocation: {
        name: 'Main Clinic',
        address1: '100 Main Street',
        city: 'Austin',
        state: 'TX',
        zipCode: '78701',
      },
    })).toThrow();
  });
});
