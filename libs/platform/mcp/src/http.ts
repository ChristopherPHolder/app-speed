import { Config, Effect, Layer, Option } from 'effect';
import { McpProtocol, McpServer } from 'effect/ai';
import { HttpRouter, HttpServerRequest, HttpServerResponse } from 'effect/http';
import {
  type AgentIdentity,
  authorizedParties,
  clerkFrontendApiUrl,
  Identity,
  type IdentityUnavailable,
  type SignInRequired,
} from '@app-speed/platform/identity';

import { McpCaller, PORTAL_CLIENT_ID } from './caller';

const scopes = ['profile', 'email'] as const;

export interface McpHttpOptions<RA, RE, RR> {
  readonly name: string;
  readonly version: string;
  readonly title?: string;
  readonly instructions?: string;
  readonly websiteUrl?: string;
  readonly registrations: Layer.Layer<RA, RE, RR>;
}

/** RFC 9728 protected resource metadata for the MCP endpoint. */
export const mcpResourceMetadata = (options: {
  readonly resource: string;
  readonly authorizationServer: string;
  readonly name: string;
  readonly websiteUrl?: string | undefined;
}) => ({
  resource: options.resource,
  authorization_servers: [options.authorizationServer],
  scopes_supported: [...scopes],
  bearer_methods_supported: ['header'],
  resource_name: options.name,
  ...(options.websiteUrl ? { resource_documentation: options.websiteUrl } : {}),
});

const challenge = (metadataUrl: string, error?: { code: string; description: string }) =>
  [
    `Bearer resource_metadata="${metadataUrl}"`,
    `scope="${scopes.join(' ')}"`,
    ...(error ? [`error="${error.code}"`, `error_description="${error.description.replaceAll('"', "'")}"`] : []),
  ].join(', ');

/** Maps an authentication failure to an OAuth error response; configuration problems are not client errors. */
const rejection = (error: SignInRequired | IdentityUnavailable, wwwAuthenticate?: string) =>
  error._tag === 'IdentityUnavailable'
    ? HttpServerResponse.jsonUnsafe(
        { error: 'temporarily_unavailable', error_description: error.message },
        { status: 503, headers: { 'Cache-Control': 'no-store' } },
      )
    : HttpServerResponse.jsonUnsafe(
        { error: 'invalid_token', error_description: error.message },
        {
          status: 401,
          headers: {
            'Cache-Control': 'no-store',
            ...(wwwAuthenticate ? { 'WWW-Authenticate': wwwAuthenticate } : {}),
          },
        },
      );

/** Runs each request as the caller that `authenticate` verifies, and answers with `reject` when it cannot. */
const authentication = (
  authenticate: (
    identity: Identity['Service'],
    authorization: string | undefined,
  ) => Effect.Effect<AgentIdentity, SignInRequired | IdentityUnavailable>,
  wwwAuthenticate?: (authorization: string | undefined, error: SignInRequired | IdentityUnavailable) => string,
) =>
  HttpRouter.middleware<{ provides: McpCaller }>()(
    Effect.gen(function* () {
      const identity = yield* Identity;
      return Effect.fnUntraced(function* <E, R>(
        httpEffect: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
      ) {
        const authorization = (yield* HttpServerRequest.HttpServerRequest).headers['authorization'];
        return yield* authenticate(identity, authorization).pipe(
          Effect.matchEffect({
            onFailure: (error) => Effect.succeed(rejection(error, wwwAuthenticate?.(authorization, error))),
            onSuccess: (caller) => Effect.provideService(httpEffect, McpCaller, caller),
          }),
        );
      });
    }),
  );

/**
 * Serves a Streamable HTTP MCP endpoint protected by Clerk OAuth access tokens.
 *
 * The endpoint is disabled unless `MCP_RESOURCE_URL` (the exact URL clients connect to, e.g.
 * `https://appspeed.dev/mcp`) is configured. Tokens must carry that URL as audience. The authorization server is the
 * Clerk Frontend API derived from `CLERK_PUBLISHABLE_KEY`, or `MCP_AUTHORIZATION_SERVER` when set.
 */
export const McpHttpLive = <RA, RE, RR>(options: McpHttpOptions<RA, RE, RR>) =>
  Layer.unwrap(
    Effect.gen(function* () {
      const configured = yield* Config.option(Config.URL('MCP_RESOURCE_URL'));
      if (Option.isNone(configured)) return Layer.empty;
      const resourceUrl = configured.value;
      // Clients compare resource identifiers exactly; a trailing slash would be a different audience.
      const resource = resourceUrl.href.replace(/\/$/, '');
      const path: `/${string}` = `/${resourceUrl.pathname.replace(/^\/|\/$/g, '')}`;
      const publishableKey = yield* Config.String('CLERK_PUBLISHABLE_KEY').pipe(Config.withDefault(''));
      const override = yield* Config.option(Config.URL('MCP_AUTHORIZATION_SERVER'));
      const authorizationServer = Option.orElse(
        Option.map(override, (url) => url.origin),
        () => clerkFrontendApiUrl(publishableKey),
      );
      if (Option.isNone(authorizationServer)) {
        // A misconfigured connector must not take the rest of the API down with it.
        yield* Effect.logError(
          'MCP endpoint disabled: MCP_RESOURCE_URL requires a valid CLERK_PUBLISHABLE_KEY or MCP_AUTHORIZATION_SERVER.',
        );
        return Layer.empty;
      }
      const metadataPath: `/${string}` = `/.well-known/oauth-protected-resource${path === '/' ? '' : path}`;
      const metadataUrl = `${resourceUrl.origin}${metadataPath}`;
      const metadataResponse = HttpServerResponse.jsonUnsafe(
        mcpResourceMetadata({
          resource,
          authorizationServer: authorizationServer.value,
          name: options.title ?? options.name,
          websiteUrl: options.websiteUrl,
        }),
        { headers: { 'Cache-Control': 'public, max-age=3600', 'Access-Control-Allow-Origin': '*' } },
      );

      const Authentication = authentication(
        (identity, authorization) => identity.authenticateAgent(authorization, resource),
        (authorization, error) =>
          challenge(metadataUrl, authorization ? { code: 'invalid_token', description: error.message } : undefined),
      );

      const Metadata = Layer.mergeAll(
        HttpRouter.add('GET', metadataPath, metadataResponse),
        // Clients that ignore the path-specific location fall back to the root document.
        ...(metadataPath === '/.well-known/oauth-protected-resource'
          ? []
          : [HttpRouter.add('GET', '/.well-known/oauth-protected-resource', metadataResponse)]),
      );

      const Server = McpServer.layerHttp({
        name: options.name,
        version: options.version,
        instructions: options.instructions,
        websiteUrl: options.websiteUrl,
        path,
        protocols: [McpProtocol.v2025_06_18, McpProtocol.v2025_11_25, McpProtocol.v2026_07_28],
        allowSessionTermination: true,
        registrations: options.registrations,
      }).pipe(Layer.provide(Authentication.layer));

      return Layer.mergeAll(Metadata, Server);
    }),
  );

/**
 * Serves the same tools to the portal, which offers them to agents in the browser through WebMCP.
 *
 * It accepts portal sessions and never OAuth tokens, just as `McpHttpLive` accepts OAuth tokens and never sessions.
 * Only the origins that sessions are issued for (`CLERK_AUTHORIZED_PARTIES`) can call it from a browser.
 */
export const McpPortalHttpLive = <RA, RE, RR>(options: McpHttpOptions<RA, RE, RR> & { readonly path: `/${string}` }) =>
  Layer.unwrap(
    Effect.gen(function* () {
      const allowedOrigins = yield* authorizedParties;
      const Authentication = authentication((identity, authorization) =>
        Effect.map(identity.authenticate(authorization), (account) => ({
          account,
          clientId: PORTAL_CLIENT_ID,
          scopes: [],
        })),
      );
      return McpServer.layerHttpRequestScoped({
        name: options.name,
        version: options.version,
        instructions: options.instructions,
        path: options.path,
        protocols: [McpProtocol.v2026_07_28],
        allowedOrigins,
        registrations: options.registrations,
      }).pipe(Layer.provide(Authentication.layer));
    }),
  );
