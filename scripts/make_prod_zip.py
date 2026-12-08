import subprocess
import os
import zipfile
import json

EXCLUDED_PREFIXES = (
    'web/electron/',
    'web/docs/',
    'web/tests/',
    'web/scratch/',
    'web/Archive/',
)

def create_prod_zip():
    repo_root = os.path.abspath(os.path.dirname(os.path.dirname(__file__)))
    web_dir = os.path.join(repo_root, 'web')
    output_zip = os.path.join(repo_root, 'prod-siteground.zip')

    if os.path.exists(output_zip):
        os.remove(output_zip)

    # 1. Get all tracked files in 'web'
    res = subprocess.run(['git', 'ls-files', 'web'], cwd=repo_root, capture_output=True, text=True, check=True)
    all_files = [f.strip() for f in res.stdout.splitlines() if f.strip()]

    # Filter out electron, docs, tests, scratch, and archive
    tracked_files = []
    for f in all_files:
        norm_f = f.replace('\\', '/')
        if any(norm_f.startswith(prefix) for prefix in EXCLUDED_PREFIXES):
            continue
        tracked_files.append(f)

    print(f"Packaging {len(tracked_files)} files from web/ (excluded electron, docs, tests, scratch)...")

    with zipfile.ZipFile(output_zip, 'w', zipfile.ZIP_DEFLATED) as z:
        added_rel_paths = set()

        for f in tracked_files:
            full_path = os.path.join(repo_root, f)
            if not os.path.isfile(full_path):
                continue
            rel_in_web = os.path.relpath(full_path, web_dir).replace('\\', '/')

            # Skip tracked .env so we write the clean production .env below
            if rel_in_web == '.env':
                continue

            # If package.json, strip devDependencies so SiteGround npm install doesn't pull thousands of dev inodes
            if rel_in_web == 'package.json':
                with open(full_path, 'r', encoding='utf-8') as pf:
                    pkg_data = json.load(pf)
                if 'devDependencies' in pkg_data:
                    del pkg_data['devDependencies']
                z.writestr('package.json', json.dumps(pkg_data, indent=2))
                added_rel_paths.add('package.json')
                print("Added package.json (stripped devDependencies for minimal inode footprint)")
                continue

            z.write(full_path, rel_in_web)
            added_rel_paths.add(rel_in_web)

        # 2. Ensure scripts/clean-cache.js and scripts/create-admin.js are included
        for script_name in ('clean-cache.js', 'create-admin.js'):
            rel_script = f'scripts/{script_name}'
            script_path = os.path.join(web_dir, 'scripts', script_name)
            if rel_script not in added_rel_paths and os.path.isfile(script_path):
                z.write(script_path, rel_script)
                added_rel_paths.add(rel_script)
                print(f"Added {rel_script}")

        # 3. Add .env configured for live SiteGround production (DEMO_MODE=false, HTTPS cookies, license salt)
        env_content = (
            "DEMO_MODE=false\n"
            "SAAS_MODE=false\n"
            "SECURE_COOKIES=true\n"
            "LICENSE_SALT=shufunk-inventory-system-secret-salt-2026\n"
        )
        z.writestr('.env', env_content)
        print("Added .env (DEMO_MODE=false, SECURE_COOKIES=true, LICENSE_SALT set)")

    size_mb = os.path.getsize(output_zip) / (1024 * 1024)
    print(f"\nSuccessfully generated {output_zip} ({size_mb:.2f} MB)")

if __name__ == '__main__':
    create_prod_zip()
