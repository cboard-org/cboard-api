# Cboard API - REST API for Cboard application

[![cboard-org](https://circleci.com/gh/cboard-org/cboard-api.svg?style=shield)](https://app.circleci.com/pipelines/github/cboard-org/cboard-api)

[Cboard](https://app.cboard.io/) is an augmentative and alternative communication (AAC) web application, allowing users with speech and language impairments (autism, cerebral palsy) to communicate by symbols and text-to-speech. This repo supports the Cboard front-end, providing backend functionality and persistence.

Learn more about the [Cboard project](https://github.com/cboard-org/cboard).

## Pre-requisites

Before installing and running the Cboard API, be sure you have **locally** installed the following tools:

- Node.js: see the `.nvmrc` file for the exact version.
- MongoDB > 4.0.0 (download [here](https://docs.mongodb.com/manual/installation/))

To make sure that the Node version you use for local development is the same the deployed server uses, we recommend using the [nvm](https://github.com/nvm-sh/nvm) tool, which simplifies version management.
It automatically installs the version listed in the `.nvmrc` file when you do `nvm install`.

Use the following commands to check that you have them successfully installed, and/or to double-check your versions:

- `node -v`
- `mongo --version`

## Install

Clone the repository and install dependencies:

```bash
$ git clone https://github.com/cboard-org/cboard-api.git
$ cd cboard-api
$ nvm install
$ npm ci
```

## Start the database

Start MongoDB. ([See MongoDB docs, if needed](https://docs.mongodb.com/manual/tutorial/manage-mongodb-processes/)).

```bash
$ mongod
```

## Configure environment variables

Create a `.env.development` file in the root directory of the project and add the following environment variables:

```env
AZURE_STORAGE_CONNECTION_STRING=your_azure_storage_connection_string
CBUILDER_APP_URL=your_cbuilder_url
FACEBOOK_APP_ID=your_facebook_app_id
FACEBOOK_APP_SECRET=your_facebook_app_secret
FACEBOOK_CALLBACK_URL=your_facebook_callback_url
GCLOUD_PROJECT=your_gcloud_project
GOOGLE_APP_ID=your_google_app_id
GOOGLE_APP_SECRET=your_google_app_secret
GOOGLE_APPLICATION_CREDENTIALS=/opt/cboard-api/google-auth.json
GOOGLE_PLAY_CREDENTIALS=/opt/cboard-api/google-play-auth.json
GOOGLE_CALLBACK_URL=your_google_callback_url
INTERNAL_API_KEY=your_internal_api_key
JWT_SECRET=your_jwt_secret
MONGO_URL=your_mongo_url
SENDGRID_API_KEY=your_sendgrid_api_key
```

### CBuilder and sign-up variables

| Variable | When to set it | What it does | If it is missing or wrong |
| --- | --- | --- | --- |
| `INTERNAL_API_KEY` | Every environment that uses CBuilder | Secret shared by both servers. CBuilder sends it to call `/cbuilder/*`, and this API sends it to fetch CBuilder boards. Use a long random value, for example from `openssl rand -hex 32`, identical in both apps, and never expose it to the browser. | Every `/cbuilder/*` call returns `401`. |
| `CBUILDER_APP_URL` | Every environment that uses CBuilder | Public URL of CBuilder, such as `https://cbuilder.example.com`. It is the base of the links emailed to CBuilder users and of the board requests to CBuilder, and it is an allowed CORS origin. | In production, CBuilder sign-up fails if it is missing or is not https. In development it defaults to `http://localhost:3000`. |
| `SIGNUP_RETURNS_ACTIVATION_CODE` | Only test deployments (QA) that run in production mode | With `true`, `POST /user` returns the activation code in `url`, which the Postman tests need. The `/cbuilder/*` endpoints never return it. **Do not set it in real production:** it lets anyone activate an account without access to its email. | The code is only sent by email, and the Postman tests cannot activate their user. Development and tests always return it. |

Rate limits and the lease and retention of CBuilder analytics events are not environment variables: they are set in `config/cbuilder.js`.

## Run the API Server

In a separate terminal tab/window, run the project server.

```bash
$ npm run dev
```

For automatically restarting the server when file changes in the directory are detected

or

```bash
$ npm run start
```

Both of them start a server process listening on port 10010. You will now be able to make calls to the API.

(If you are having trouble, make sure you have successfully installed the pre-requisites -- see "Pre-requisites" section above.)

## See API Paths

Swagger provides an interactive, browser-based editor. To visualize available API endpoints:

```bash
$ localhost:10010/docs/
```

That show API swagger editor (as shown below):

<img src='https://i.imgur.com/pt0eJVQ.png' width='600' alt='Cboard API Swagger'>

## Mailing system configuration

When a new user is created using the API, some verification emails are generated. To use a specific SMPT server, locally edit the following file to use values for an SMTP server you own:
**config/env/development.js**
And look for following config block:

```javascript
    emailTransport: {
        from: 'cboard@cboard.io',
        host: 'smtp.sendgrid.net',
        port: 465,
        secure: true,
        service: 'Sendgrid',
        auth: {
            user: 'apikey',
            pass: process.env.SENDGRID_API_KEY
        }
    }
```

## Testing

There are two types of tests in the repository, that can help you with the development and the debugging of the api service:

- Postman tests
- Mocha tests

### Postman tests

Postman is a scalable API testing tool, and we mainly use it for debugging and testing during the development process. These tests are loocated under the following folder:

```
cboard-api/test/postman
```

There, you can find a **postman collection file**. This file can be imported as a new collection into Postman and you will see a list of requests and tests that you can use to exercise the cboard API.
Note: you will need a deployed and well configured cboard-api instance running on your server to execute the tests against to.
The collection activates its test user with the `url` field of the sign-up response. An instance that runs in production mode leaves that field out unless `SIGNUP_RETURNS_ACTIVATION_CODE=true` is set.

![Cboard API Postman](public/images/postman.png)

### Mocha Tests

Mocha is a javascript framework for Node.js which allows Asynchronous testing. We have developed a few Mocha test suites that are running everytime a new Pull Request is created / updated.
The goal of these tests is to verify that all of the api calls are functional and you are not introducing regression bugs into the code base.
The command to run the Mocha tests is simply:

```
npm test
```

The tests start their own temporary MongoDB with [mongodb-memory-server](https://github.com/typegoose/mongodb-memory-server), so you don't need a database running. The first run downloads the MongoDB binary and caches it in `~/.cache/mongodb-binaries`. The MongoDB version is set under `config.mongodbMemoryServer` in `package.json`.

### Lint

Run `npm run lint`. Existing findings are recorded in `eslint-suppressions.json`. If you fix one, lint (and the pre-commit hook) fails until you update the baseline: run `npx eslint . --prune-suppressions` and commit the updated file with your fix.

## License

Code - [GPLv3](https://github.com/shayc/cboard/blob/master/LICENSE)  
Symbols - [CC BY-SA](https://creativecommons.org/licenses/by-sa/2.0/uk/)
