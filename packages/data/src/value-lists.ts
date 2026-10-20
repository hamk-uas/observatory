import type { ErrorObject } from 'ajv';

/**
 * The vendored schemas list allowed values as `oneOf` of titled constants instead of `enum`. A value outside such a
 * list fails every branch: Ajv reports one `const` error per allowed value plus a `oneOf` error. This replaces them
 * with a single `enum` error listing the allowed values, as the published `enum` would have produced.
 */
export function collapseValueListErrors(errors: readonly ErrorObject[]): ErrorObject[] {
    const replaced = new Map<ErrorObject, ErrorObject>();
    const consumed = new Set<ErrorObject>();
    for (const error of errors) {
        if (error.keyword !== 'oneOf' && error.keyword !== 'anyOf') continue;
        const prefix = `${error.schemaPath}/`;
        const branches = errors.filter((other) => other !== error && other.schemaPath.startsWith(prefix) && other.instancePath === error.instancePath);
        if (branches.length === 0 || !branches.every((other) => other.keyword === 'const' && /^\d+\/const$/.test(other.schemaPath.slice(prefix.length)))) continue;
        const allowedValues = branches.map((other) => other.params.allowedValue);
        branches.forEach((branch) => consumed.add(branch));
        replaced.set(error, {
            ...error,
            keyword: 'enum',
            params: { allowedValues },
            message: 'must be equal to one of the allowed values',
        });
    }
    return errors.filter((error) => !consumed.has(error)).map((error) => replaced.get(error) ?? error);
}
