#!/usr/bin/env python3
"""Retarget the fake-codesigning provisioning profiles to another bundle id and re-sign them.

build-system/fake-codesigning/profiles are issued for `ph.telegra.Telegraph`; Make.py only picks
up a profile whose `application-identifier` is `<team_id>.<bundle_id>` from the chosen build
configuration. This rewrites that identifier (and every other mention of the old bundle id,
i.e. the extensions) and signs the profile again with build-system/fake-codesigning/certs.

  build-system/GGRetargetProfiles.py --teamId C67CF9S4VU --bundleId org.ghostgram.app \
      --destination build-output/codesigning

The destination is a `--codesigningInformationPath` directory: {certs,profiles}.
"""

import argparse
import os
import plistlib
import shutil
import subprocess
import sys
import tempfile


def run(arguments, stdin=None):
    result = subprocess.run(arguments, input=stdin, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    if result.returncode != 0:
        sys.stderr.write(result.stderr.decode('utf-8', 'replace'))
        raise SystemExit('failed: {}'.format(' '.join(arguments)))
    return result.stdout


def decode_profile(path):
    # Same command BuildConfiguration.py uses; the signature is not verified.
    data = run(['openssl', 'smime', '-inform', 'der', '-verify', '-noverify', '-in', path])
    return plistlib.loads(data)


def sign_profile(plist_bytes, certificate_path, key_path, destination):
    with tempfile.TemporaryDirectory() as temp:
        payload = os.path.join(temp, 'payload.plist')
        with open(payload, 'wb') as file:
            file.write(plist_bytes)
        run([
            'openssl', 'cms', '-sign', '-binary', '-nodetach', '-outform', 'der',
            '-signer', certificate_path, '-inkey', key_path,
            '-in', payload, '-out', destination,
        ])


def export_signing_material(p12_path, destination_dir):
    password = ''  # fake-codesigning uses an empty password
    pem = run(['openssl', 'pkcs12', '-in', p12_path, '-passin', 'pass:' + password, '-nodes', '-legacy'])
    certificate_path = os.path.join(destination_dir, 'signing-certificate.pem')
    key_path = os.path.join(destination_dir, 'signing-key.pem')

    def extract(label):
        begin = '-----BEGIN ' + label + '-----'
        end = '-----END ' + label + '-----'
        start = pem.find(begin.encode('utf-8'))
        if start < 0:
            return ''
        stop = pem.find(end.encode('utf-8'), start)
        return pem[start:stop + len(end)].decode('utf-8') + '\n'

    certificate = extract('CERTIFICATE')
    key = extract('PRIVATE KEY')
    if not certificate or not key:
        raise SystemExit('could not read a certificate and a private key from {}'.format(p12_path))
    with open(certificate_path, 'w') as file:
        file.write(certificate)
    with open(key_path, 'w') as file:
        file.write(key)
    os.chmod(key_path, 0o600)
    return certificate_path, key_path


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--teamId', required=True)
    parser.add_argument('--bundleId', required=True)
    parser.add_argument('--source', default='build-system/fake-codesigning')
    parser.add_argument('--destination', required=True)
    arguments = parser.parse_args()

    source_profiles = os.path.join(arguments.source, 'profiles')
    if not os.path.isdir(source_profiles):
        raise SystemExit('{} does not exist'.format(source_profiles))

    profiles_dir = os.path.join(arguments.destination, 'profiles')
    certs_dir = os.path.join(arguments.destination, 'certs')
    shutil.rmtree(profiles_dir, ignore_errors=True)
    os.makedirs(profiles_dir, exist_ok=True)
    os.makedirs(certs_dir, exist_ok=True)

    for name in os.listdir(os.path.join(arguments.source, 'certs')):
        if name.endswith('.p12') or name.endswith('.cer'):
            shutil.copyfile(os.path.join(arguments.source, 'certs', name), os.path.join(certs_dir, name))

    certificate_path, key_path = export_signing_material(
        os.path.join(arguments.source, 'certs', 'SelfSigned.p12'), certs_dir)

    old_prefix = 'ph.telegra.Telegraph'
    new_prefix = arguments.bundleId
    written = []
    for name in sorted(os.listdir(source_profiles)):
        if not name.endswith('.mobileprovision'):
            continue
        profile = decode_profile(os.path.join(source_profiles, name))
        identifier = profile['Entitlements'].get('application-identifier', '')
        if not identifier.startswith(arguments.teamId + '.' + old_prefix):
            print('skipping {}: application-identifier is {}'.format(name, identifier))
            continue
        # Drop the signature inside the payload; signing again below replaces it.
        profile.pop('DER-Encoded-Profile', None)
        payload = plistlib.dumps(profile)
        payload = payload.replace(old_prefix.encode('utf-8'), new_prefix.encode('utf-8'))
        sign_profile(payload, certificate_path, key_path, os.path.join(profiles_dir, name))
        written.append(name)
        print('retargeted {}: {} -> {}'.format(
            name,
            identifier,
            profile['Entitlements']['application-identifier'].replace(old_prefix, new_prefix)))

    if not written:
        raise SystemExit('no provisioning profiles were retargeted')
    print('wrote {} profiles to {}'.format(len(written), profiles_dir))


if __name__ == '__main__':
    main()
