import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';

const require = createRequire(import.meta.url);
const { MeetStream } = require('../dist/nodes/MeetStream/MeetStream.node.js');
const { NodeApiError } = require('n8n-workflow');

function executionContext(
	parameters,
	request = async () => ({ ok: true }),
	continueOnFail = false,
) {
	return {
		getInputData: () => [{ json: {} }],
		getNode: () => ({
			name: 'MeetStream',
			type: 'n8n-nodes-meetstream.meetStream',
			typeVersion: 1,
			position: [0, 0],
			parameters: {},
		}),
		getNodeParameter: (name, _itemIndex, fallback) => parameters[name] ?? fallback,
		continueOnFail: () => continueOnFail,
		helpers: { httpRequestWithAuthentication: request },
	};
}

test('each MeetStream operation sends the documented request shape', async () => {
	assert.equal(new MeetStream().description.properties.find(({ name }) => name === 'videoRequired').default, false);
	const cases = [
		{
			parameters: {
				operation: 'createBot',
				meetingLink: 'https://meet.google.com/qhv-rnzw-ktp',
				botName: 'Recorder',
			},
			method: 'POST',
			url: '/bots/create_bot',
			body: {
				meeting_link: 'https://meet.google.com/qhv-rnzw-ktp',
				bot_name: 'Recorder',
				video_required: false,
			},
		},
		{
			parameters: { operation: 'getBot', botId: 'bot/with spaces' },
			method: 'GET',
			url: '/bots/bot%2Fwith%20spaces/detail',
		},
		{
			parameters: { operation: 'getTranscriptions', botId: 'bot/with spaces' },
			method: 'GET',
			url: '/bots/bot%2Fwith%20spaces/transcriptions',
		},
		{
			parameters: { operation: 'getRecording', botId: 'bot/with spaces' },
			method: 'GET',
			url: '/bots/bot%2Fwith%20spaces/get_video',
		},
		{
			parameters: { operation: 'removeBot', botId: 'bot/with spaces' },
			method: 'GET',
			url: '/bots/bot%2Fwith%20spaces/remove_bot',
		},
		{
			parameters: { operation: 'getTranscript', transcriptId: 'transcript/with spaces', raw: true },
			method: 'GET',
			url: '/transcript/transcript%2Fwith%20spaces/get_transcript',
			qs: { raw: true },
		},
	];

	for (const expected of cases) {
		let captured;
		const node = new MeetStream();
		const output = await node.execute.call(
			executionContext(expected.parameters, async (_credential, options) => {
				captured = options;
				return { success: true };
			}),
		);
		assert.deepEqual(output, [[{ json: { success: true }, pairedItem: { item: 0 } }]]);
		assert.equal(captured.baseURL, 'https://api.meetstream.ai/api/v1');
		assert.equal(captured.allowedDomains, 'api.meetstream.ai');
		assert.equal(captured.timeout, 60_000);
		assert.equal(captured.method, expected.method);
		assert.equal(captured.url, expected.url);
		assert.deepEqual(captured.body, expected.body);
		assert.deepEqual(captured.qs, expected.qs);
	}
});

test('Create Bot supports scheduling, callbacks, correlation, and post-call transcription', async () => {
	let captured;
	const node = new MeetStream();
	await node.execute.call(
		executionContext(
			{
				operation: 'createBot',
				meetingLink: 'https://meet.google.com/qhv-rnzw-ktp',
				botName: 'Calendar Recorder',
				videoRequired: true,
				callbackUrl: 'https://n8n.example/webhook/meetstream-events',
				joinAt: '2026-10-01T10:00:00.000Z',
				deduplicationKey: 'calendar-event-42',
				idempotencyKey: 'request-42',
				customAttributes: '{"hubspot_contact_id":"123"}',
				transcriptionMode: 'postCall',
				postCallProvider: 'deepgram',
				transcriptionLanguage: 'en',
				providerOptions: '{"paragraphs":false}',
			},
			async (_credential, options) => {
				captured = options;
				return { statusCode: 201, body: { bot_id: 'bot-42' } };
			},
		),
	);
	assert.deepEqual(captured.headers, { 'Idempotency-Key': 'request-42' });
	assert.equal(captured.returnFullResponse, true);
	assert.equal(captured.ignoreHttpStatusErrors, true);
	assert.deepEqual(captured.body, {
		meeting_link: 'https://meet.google.com/qhv-rnzw-ktp',
		bot_name: 'Calendar Recorder',
		video_required: true,
		callback_url: 'https://n8n.example/webhook/meetstream-events',
		join_at: '2026-10-01T10:00:00.000Z',
		deduplication_key: 'calendar-event-42',
		custom_attributes: { hubspot_contact_id: '123' },
		recording_config: {
			transcript: {
				provider: {
					deepgram: {
						model: 'nova-3',
						language: 'en',
						punctuate: true,
						smart_format: true,
						diarize: true,
						paragraphs: false,
						numerals: true,
						filler_words: false,
						utterances: true,
						utt_split: 0.8,
						detect_language: false,
					},
				},
			},
		},
	});
});

test('an Idempotency-Key replay response is treated as a successful Create Bot result', async () => {
	const node = new MeetStream();
	const output = await node.execute.call(
		executionContext(
			{
				operation: 'createBot',
				meetingLink: 'https://meet.google.com/qhv-rnzw-ktp',
				botName: 'Recorder',
				idempotencyKey: 'stable-request-key',
			},
			async () => ({ statusCode: 507, body: { bot_id: 'existing-bot' } }),
		),
	);
	assert.deepEqual(output, [[{
		json: { bot_id: 'existing-bot' },
		pairedItem: { item: 0 },
	}]]);
});

test('other HTTP errors are not hidden when idempotency handling is enabled', async () => {
	const node = new MeetStream();
	await assert.rejects(
		node.execute.call(
			executionContext(
				{
					operation: 'createBot',
					meetingLink: 'https://meet.google.com/qhv-rnzw-ktp',
					botName: 'Recorder',
					idempotencyKey: 'stable-request-key',
				},
				async () => ({ statusCode: 429, body: { message: 'Too many requests' } }),
			),
		),
	);
});

test('Create Bot supports the documented live-transcription request shape', async () => {
	let captured;
	const node = new MeetStream();
	await node.execute.call(
		executionContext(
			{
				operation: 'createBot',
				meetingLink: 'https://zoom.us/j/95028437166',
				botName: 'Live Notes',
				transcriptionMode: 'live',
				liveProvider: 'deepgram_streaming',
				liveWebhookUrl: 'https://n8n.example/webhook/meetstream-live',
			},
			async (_credential, options) => {
				captured = options;
				return { bot_id: 'bot-live' };
			},
		),
	);
	assert.deepEqual(captured.body.live_transcription_required, {
		webhook_url: 'https://n8n.example/webhook/meetstream-live',
	});
	assert.deepEqual(captured.body.recording_config.transcript.provider.deepgram_streaming, {
		transcription_mode: 'sentence',
		model: 'nova-2',
		language: 'en',
		punctuate: true,
		smart_format: true,
		endpointing: 300,
		vad_events: true,
		utterance_end_ms: 1000,
		encoding: 'linear16',
		channels: 1,
	});
});

test('top-level array API responses are wrapped in a data property', async () => {
	const node = new MeetStream();
	const output = await node.execute.call(
		executionContext(
			{ operation: 'getTranscript', transcriptId: 'transcript-1', raw: false },
			async () => [{ speaker: 'Alex', transcript: 'Hello' }],
		),
	);
	assert.deepEqual(output, [[{
		json: { data: [{ speaker: 'Alex', transcript: 'Hello' }] },
		pairedItem: { item: 0 },
	}]]);
});

test('invalid, blank, and unsupported inputs fail before an API request', async () => {
	const invalidCases = [
		{ operation: 'createBot', meetingLink: '' },
		{ operation: 'createBot', meetingLink: 'http://meet.google.com/qhv-rnzw-ktp' },
		{ operation: 'createBot', meetingLink: 'https://meet.google.com/qhv-rnzw-ktp', callbackUrl: 'http://localhost:5678/webhook/test' },
		{ operation: 'createBot', meetingLink: 'https://meet.google.com/qhv-rnzw-ktp', joinAt: 'not-a-date' },
		{ operation: 'createBot', meetingLink: 'https://meet.google.com/qhv-rnzw-ktp', customAttributes: '[]' },
		{ operation: 'createBot', meetingLink: 'https://meet.google.com/qhv-rnzw-ktp', customAttributes: 'null' },
		{ operation: 'createBot', meetingLink: 'https://meet.google.com/qhv-rnzw-ktp', transcriptionMode: 'live', liveWebhookUrl: '' },
		{ operation: 'createBot', meetingLink: 'https://meet.google.com/qhv-rnzw-ktp', transcriptionMode: 'postCall', providerOptions: 'null' },
		{ operation: 'createBot', meetingLink: 'https://meet.google.com/qhv-rnzw-ktp', deduplicationKey: 'line\nbreak' },
		{ operation: 'getBot', botId: '   ' },
		{ operation: 'getTranscript', transcriptId: '   ' },
		{ operation: 'getSummary', botId: 'bot-1' },
		{ operation: 'not-real', botId: 'bot-1' },
		{ operation: 'constructor', botId: 'bot-1' },
		{ operation: 'toString', botId: 'bot-1' },
		{ operation: '__proto__', botId: 'bot-1' },
	];

	for (const parameters of invalidCases) {
		let requested = false;
		const node = new MeetStream();
		await assert.rejects(
			node.execute.call(
				executionContext(parameters, async () => {
					requested = true;
					return {};
				}),
			),
		);
		assert.equal(requested, false);
	}
});

test('continue on fail returns a paired error item when the API rejects a request', async () => {
	const node = new MeetStream();
	const output = await node.execute.call(
		executionContext(
			{ operation: 'getBot', botId: 'bot-1' },
			async () => {
				throw new Error('MeetStream unavailable');
			},
			true,
		),
	);
	assert.deepEqual(output, [
		[{ json: { error: 'MeetStream unavailable' }, pairedItem: { item: 0 } }],
	]);
});

test('batch execution preserves item links and continues after a failed item when requested', async () => {
	let requests = 0;
	const context = executionContext({}, async (_credential, options) => {
		requests++;
		if (options.url.includes('bad')) throw new Error('rate limited');
		return { url: options.url };
	}, true);
	context.getInputData = () => ['one', 'bad', 'three'].map(botId => ({ json: { botId } }));
	context.getNodeParameter = (name, index) => name === 'operation' ? 'getBot' : ['one', 'bad', 'three'][index];
	const [items] = await new MeetStream().execute.call(context);
	assert.equal(requests, 3);
	assert.deepEqual(items.map(item => item.pairedItem.item), [0, 1, 2]);
	assert.equal(items[1].json.error, 'rate limited');
	assert.match(items[2].json.url, /three/);
});

test('idempotent creates surface authentication, rate-limit, and server errors without retry loops', async () => {
	for (const statusCode of [400, 401, 403, 404, 409, 429, 500, 503]) {
		let requests = 0;
		await assert.rejects(new MeetStream().execute.call(executionContext({
			operation: 'createBot', meetingLink: 'https://meet.google.com/qhv-rnzw-ktp', idempotencyKey: 'test',
		}, async () => {
			requests++;
			return { statusCode, body: { message: `HTTP ${statusCode}` } };
		})), error => {
			assert.ok(error instanceof NodeApiError);
			assert.equal(error.httpCode, String(statusCode));
			assert.equal(error.context.itemIndex, 0);
			return true;
		});
		assert.equal(requests, 1);
	}
});

test('API helper errors preserve their status, identity, and failing batch index', async () => {
	const context = executionContext({ operation: 'getBot', botId: 'bot-1' });
	const error = new NodeApiError(context.getNode(), { message: 'Rate limit' }, { httpCode: '429' });
	context.getInputData = () => [{ json: {} }, { json: {} }];
	let requests = 0;
	context.helpers.httpRequestWithAuthentication = async () => {
		if (++requests === 2) throw error;
		return { ok: true };
	};
	await assert.rejects(new MeetStream().execute.call(context), actual => {
		assert.equal(actual, error);
		assert.equal(actual.httpCode, '429');
		assert.equal(actual.context.itemIndex, 1);
		return true;
	});
});
