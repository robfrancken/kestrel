import { REVIEW_IMAGE_STATUS_CONTEXT, type AccountKind } from '@suite/contracts';

// The CI workflow that builds a pull request's image (review Phase 3 plan §3.5; 2.74.0), as text to copy: it builds
// each head, pushes it to the code host's registry, and records it on the commit as the `preview-image` status that
// review offers Run image for. {brand} never commits it. The image follows the container contract: one HTTP port
// (8080, or the project file's sites.image.port), a non-production APP_ENV set by the run, migrations and seeding at
// its own start, and no secret.

const CONTRACT = [
  '# The image serves HTTP on port 8080 (or the project file’s sites.image.port), migrates and seeds its own',
  '# database when it starts, and needs no secret: Run image passes none.',
];

const GITHUB = [
  '# Builds an image of each pull request head and records it on the commit for Run image.',
  ...CONTRACT,
  'name: Preview image',
  'on:',
  '  pull_request:',
  'permissions:',
  '  contents: read',
  '  packages: write',
  '  statuses: write',
  'jobs:',
  '  image:',
  '    runs-on: ubuntu-latest',
  '    steps:',
  '      - uses: actions/checkout@v4',
  '      - id: name',
  '        run: echo "image=ghcr.io/${GITHUB_REPOSITORY,,}" >> "$GITHUB_OUTPUT"',
  '      - uses: docker/login-action@v3',
  '        with:',
  '          registry: ghcr.io',
  '          username: ${{ github.actor }}',
  '          password: ${{ secrets.GITHUB_TOKEN }}',
  '      - id: build',
  '        uses: docker/build-push-action@v6',
  '        with:',
  '          push: true',
  '          tags: ${{ steps.name.outputs.image }}:pr-${{ github.event.number }}',
  '      - name: Record the image on the commit',
  '        env:',
  '          GH_TOKEN: ${{ secrets.GITHUB_TOKEN }}',
  '          IMAGE: ${{ steps.name.outputs.image }}@${{ steps.build.outputs.digest }}',
  '          SHA: ${{ github.event.pull_request.head.sha }}',
  '        run: |',
  `          gh api "repos/$GITHUB_REPOSITORY/statuses/$SHA" -f state=success -f context=${REVIEW_IMAGE_STATUS_CONTEXT} -f description="$IMAGE"`,
  '',
];

const GITLAB = [
  '# Builds an image of each merge request head and records it on the commit for Run image.',
  ...CONTRACT,
  '# PREVIEW_STATUS_TOKEN: a masked project access token with the api scope and the Developer role, which posts the',
  '# commit status (a job token can’t).',
  'preview-image:',
  '  stage: build',
  '  image: docker:27',
  '  services:',
  '    - docker:27-dind',
  '  rules:',
  '    - if: $CI_PIPELINE_SOURCE == "merge_request_event"',
  '  script:',
  '    - echo "$CI_REGISTRY_PASSWORD" | docker login -u "$CI_REGISTRY_USER" --password-stdin "$CI_REGISTRY"',
  '    - docker build -t "$CI_REGISTRY_IMAGE:mr-$CI_MERGE_REQUEST_IID" .',
  '    - docker push "$CI_REGISTRY_IMAGE:mr-$CI_MERGE_REQUEST_IID"',
  `    - DIGEST=$(docker inspect --format '{{index .RepoDigests 0}}' "$CI_REGISTRY_IMAGE:mr-$CI_MERGE_REQUEST_IID" | cut -d@ -f2)`,
  '    - apk add --no-cache curl',
  '    - >',
  '      curl --fail -X POST -H "PRIVATE-TOKEN: $PREVIEW_STATUS_TOKEN"',
  `      --data-urlencode "state=success" --data-urlencode "name=${REVIEW_IMAGE_STATUS_CONTEXT}"`,
  '      --data-urlencode "description=$CI_REGISTRY_IMAGE@$DIGEST"',
  '      "$CI_API_V4_URL/projects/$CI_PROJECT_ID/statuses/$CI_COMMIT_SHA"',
  '',
];

/** The workflow for the repository's code host: GitHub Actions, or GitLab CI. */
export const imageWorkflow = (kind: AccountKind): string => (kind === 'gitlab' ? GITLAB : GITHUB).join('\n');
