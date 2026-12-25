document.addEventListener('DOMContentLoaded', () => {
    const fileInput = document.getElementById('fileInput');
    const exportBtn = document.getElementById('exportBtn');
    const logBox = document.getElementById('log');
    let selectedFile = null;

    if (!fileInput || !exportBtn) {
        console.error('Không tìm thấy thẻ fileInput hoặc exportBtn trong HTML!');
        return;
    }

    function log(msg) {
        if (logBox) {
            logBox.textContent += '\n' + msg;
            logBox.scrollTop = logBox.scrollHeight;
        }
    }

    fileInput.addEventListener('change', (e) => {
        selectedFile = e.target.files[0];
        exportBtn.disabled = !selectedFile;
        if (logBox) {
            logBox.textContent = selectedFile ? `Đã chọn: ${selectedFile.name}` : 'Sẵn sàng...';
        }
    });

    exportBtn.addEventListener('click', async () => {
        if (!selectedFile) return;
        exportBtn.disabled = true;
        log('Đang giải nén file .scworld...');

        try {
            const zip = await JSZip.loadAsync(selectedFile);
            const projectXmlFile = zip.file(/Project\.xml$/i)[0];

            // Quét toàn bộ file Region trong thư mục Regions/
            const regionEntries = [];
            zip.forEach((relativePath, file) => {
                const match = relativePath.match(/Regions\/Region\s*(-?\d+)\s*,\s*(-?\d+)\.dat$/i);
                if (match) {
                    regionEntries.push({
                        rx: parseInt(match[1], 10),
                        rz: parseInt(match[2], 10),
                        file: file
                    });
                }
            });

            if (!projectXmlFile || regionEntries.length === 0) {
                const allFiles = Object.keys(zip.files).join('\n - ');
                throw new Error(`Không tìm thấy Project.xml hoặc thư mục Regions/.\nCác file hiện có:\n - ${allFiles}`);
            }

            // 1. Đọc vị trí người chơi từ Project.xml để làm tâm xuất map
            const xmlText = await projectXmlFile.async('text');
            const playerPos = parsePlayerPosition(xmlText);
            const centerChunkX = Math.floor(playerPos.x / 16);
            const centerChunkZ = Math.floor(playerPos.z / 16);
            const radiusInput = document.getElementById('radiusInput');
            const radius = radiusInput ? (parseInt(radiusInput.value, 10) || 6) : 6;
            const blocksDataInput = document.getElementById('blocksDataInput');
            const textureSlots = blocksDataInput && blocksDataInput.files[0]
                ? parseTextureSlots(await blocksDataInput.files[0].text())
                : new Map();

            log(`Tâm xuất tại Chunk (${centerChunkX}, ${centerChunkZ}), bán kính ${radius} chunk...`);
            if (textureSlots.size === 0) {
                log('Cảnh báo: Chưa chọn BlocksData.txt; UV sẽ dùng ánh xạ dự phòng không chính xác.');
            }
            log(`Tìm thấy ${regionEntries.length} file Region. Đang giải mã dữ liệu...`);

            // 2. Giải mã các file Region X,Z.dat
            const chunksMap = await parseRegions(regionEntries, centerChunkX, centerChunkZ, radius, log);
            log(`Đã giải mã thành công ${chunksMap.size} chunk trong bán kính chọn.`);
            log('Lưu ý: Region chỉ chứa chunk đã thay đổi; địa hình mặc định không được lưu sẽ không xuất hiện trong OBJ.');

            if (chunksMap.size === 0) {
                throw new Error('Không có chunk nào nằm trong bán kính chọn. Hãy thử tăng bán kính chunk lên (ví dụ 16).');
            }

            // 3. Dựng lưới 3D (.obj) có lọc mặt khuất (Face Culling)
            log('Đang dựng lưới 3D và tối ưu mặt khuất...');
            const objContent = buildObjMesh(chunksMap, centerChunkX, centerChunkZ, textureSlots);

            // 4. Đóng gói .obj + .mtl (+ Blocks.png nếu có trên host) thành file ZIP tải về
            log('Đang đóng gói file tải xuống...');
            const outZip = new JSZip();
            outZip.file('ExportedWorld.obj', objContent);
            outZip.file('ExportedWorld.mtl', 'newmtl BlocksMaterial\nKd 1.000 1.000 1.000\nmap_Kd Blocks.png\n');

            const atlasInput = document.getElementById('blocksAtlasInput');
            const atlasFile = atlasInput && atlasInput.files[0];
            if (atlasFile) {
                const bitmap = await createImageBitmap(atlasFile);
                const canvas = document.createElement('canvas');
                canvas.width = bitmap.width;
                canvas.height = bitmap.height;
                const context = canvas.getContext('2d');
                if (!context) throw new Error('Không thể tạo canvas để chuyển atlas sang PNG.');
                context.drawImage(bitmap, 0, 0);
                bitmap.close();
                const atlasBlob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
                if (!atlasBlob) throw new Error('Không thể chuyển atlas sang PNG.');
                outZip.file('Blocks.png', atlasBlob);
            } else {
                try {
                    const texResp = await fetch('Blocks.png');
                    if (texResp.ok) outZip.file('Blocks.png', await texResp.blob());
                } catch (_) {}
            }

            const blob = await outZip.generateAsync({ type: 'blob', compression: 'DEFLATE' });
            const link = document.createElement('a');
            link.href = URL.createObjectURL(blob);
            link.download = selectedFile.name.replace(/\.scworld$/i, '') + '_3D.zip';
            link.click();

            log('Hoàn tất! Hãy giải nén file ZIP và mở ExportedWorld.obj trong Blender.');
        } catch (err) {
            log('LỖI: ' + err.message);
            console.error(err);
        } finally {
            exportBtn.disabled = false;
        }
    });

    function parsePlayerPosition(xmlText) {
        const match = xmlText.match(/Name="Position"\s+Type="Vector3"\s+Value="([^"]+)"/);
        if (match) {
            const [x, y, z] = match[1].split(',').map(Number);
            return { x: x || 0, y: y || 64, z: z || 0 };
        }
        return { x: 0, y: 64, z: 0 };
    }

    function parseTextureSlots(text) {
        const [headerLine, ...rows] = text.replace(/^\uFEFF/, '').split(/\r?\n/);
        const headers = headerLine ? headerLine.split(';').map(value => value.trim()) : [];
        const classIndex = headers.indexOf('Class Name');
        const slotIndex = headers.indexOf('DefaultTextureSlot');
        if (classIndex < 0 || slotIndex < 0) {
            throw new Error('BlocksData.txt không có cột Class Name hoặc DefaultTextureSlot.');
        }

        const slots = new Map();
        let blockId = -1;
        for (const row of rows) {
            const columns = row.split(';');
            const className = columns[classIndex] ? columns[classIndex].trim() : '';
            if (!className || className === 'ShadowBlock') continue;
            blockId++;

            const slot = Number.parseInt(columns[slotIndex], 10);
            if (Number.isInteger(slot) && slot >= 0 && slot < 256) {
                slots.set(blockId, slot);
            }
        }
        return slots;
    }

    async function parseRegions(regionEntries, centerX, centerZ, radius, logFn) {
        const chunksMap = new Map();

        for (const reg of regionEntries) {
            const regMinX = reg.rx * 16;
            const regMaxX = regMinX + 15;
            const regMinZ = reg.rz * 16;
            const regMaxZ = regMinZ + 15;
            if (regMaxX < centerX - radius || regMinX > centerX + radius ||
                regMaxZ < centerZ - radius || regMinZ > centerZ + radius) {
                continue;
            }

            const regBuffer = await reg.file.async('arraybuffer');
            if (regBuffer.byteLength < 2048) continue;

            const magic = String.fromCharCode(...new Uint8Array(regBuffer, 0, 4));
            if (magic !== 'RGN1') {
                logFn(`Cảnh báo: Bỏ qua ${reg.file.name} vì header không phải RGN1.`);
                continue;
            }

            const view = new DataView(regBuffer);

            for (let i = 0; i < 256; i++) {
                const entryOffset = 4 + i * 8;
                const offset = view.getUint32(entryOffset, true);
                const size = view.getUint32(entryOffset + 4, true);
                if (offset === 0 || size === 0 || offset + 4 + size > regBuffer.byteLength) continue;

                const localX = i % 16;
                const localZ = Math.floor(i / 16);
                const cx = reg.rx * 16 + localX;
                const cz = reg.rz * 16 + localZ;

                if (Math.abs(cx - centerX) > radius || Math.abs(cz - centerZ) > radius) continue;

                const chunkMagic = String.fromCharCode(...new Uint8Array(regBuffer, offset, 4));
                if (chunkMagic !== 'CHK1') {
                    logFn(`Cảnh báo: Bỏ qua chunk (${cx}, ${cz}) vì thiếu header CHK1.`);
                    continue;
                }

                const compressedSlice = new Uint8Array(regBuffer, offset + 4, size);
                let rawBytes;
                try {
                    rawBytes = pako.inflateRaw(compressedSlice);
                } catch (error) {
                    logFn(`Cảnh báo: Bỏ qua chunk (${cx}, ${cz}) do lỗi Deflate: ${String(error)}`);
                    continue;
                }

                const height = 256;
                const totalCells = 16 * height * 16;
                const blocks = new Int32Array(totalCells);
                const cellView = new DataView(rawBytes.buffer, rawBytes.byteOffset, rawBytes.byteLength);
                let ptr = 256;
                let cellIdx = 0;
                let invalidRle = rawBytes.byteLength < ptr;

                while (!invalidRle && ptr < rawBytes.byteLength && cellIdx < totalCells) {
                    if (ptr + 4 > rawBytes.byteLength) {
                        invalidRle = true;
                        break;
                    }

                    const packedValue = cellView.getUint32(ptr, true);
                    ptr += 4;
                    const shortCount = (packedValue >>> 10) & 0xF;
                    let runLength = shortCount + 1;
                    if (shortCount === 15) {
                        if (ptr >= rawBytes.byteLength) {
                            invalidRle = true;
                            break;
                        }
                        runLength = 16 + rawBytes[ptr++];
                    }

                    if (cellIdx + runLength > totalCells) {
                        invalidRle = true;
                        break;
                    }

                    const cleanValue = packedValue & ~0x3C00;
                    for (let r = 0; r < runLength; r++) {
                        const streamIndex = cellIdx++;
                        const x = streamIndex & 15;
                        const z = (streamIndex >>> 4) & 15;
                        const y = streamIndex >>> 8;
                        blocks[y + x * height + z * height * 16] = cleanValue;
                    }
                }

                if (invalidRle || cellIdx !== totalCells || ptr !== rawBytes.byteLength) {
                    logFn(`Cảnh báo: Bỏ qua chunk (${cx}, ${cz}) do dữ liệu RLE không hợp lệ.`);
                    continue;
                }

                chunksMap.set(`${cx},${cz}`, { cx, cz, height, blocks });
            }
        }
        return chunksMap;
    }

    function buildObjMesh(chunksMap, centerChunkX, centerChunkZ, textureSlots) {
        const lines = ['# Survivalcraft 2 Web Exporter (Region Format)', 'mtllib ExportedWorld.mtl', 'usemtl BlocksMaterial'];
        let vOffset = 1;
        const uvInset = 0.5 / 512;

        const faces = [
            { dir: [0, 1, 0], verts: [[0,1,0], [0,1,1], [1,1,1], [1,1,0]] }, // Trên (+Y)
            { dir: [0, -1, 0], verts: [[0,0,0], [1,0,0], [1,0,1], [0,0,1]] }, // Dưới (-Y)
            { dir: [1, 0, 0], verts: [[1,0,0], [1,1,0], [1,1,1], [1,0,1]] }, // Phải (+X)
            { dir: [-1, 0, 0], verts: [[0,0,0], [0,0,1], [0,1,1], [0,1,0]] }, // Trái (-X)
            { dir: [0, 0, 1], verts: [[0,0,1], [1,0,1], [1,1,1], [0,1,1]] }, // Trước (+Z)
            { dir: [0, 0, -1], verts: [[0,0,0], [0,1,0], [1,1,0], [1,0,0]] }  // Sau (-Z)
        ];

        for (const [, chunk] of chunksMap.entries()) {
            const { cx, cz, height, blocks } = chunk;
            const wxBase = (cx - centerChunkX) * 16;
            const wzBase = (cz - centerChunkZ) * 16;

            for (let x = 0; x < 16; x++) {
                for (let z = 0; z < 16; z++) {
                    for (let y = 0; y < height; y++) {
                        const cellValue = blocks[y + x * height + z * height * 16];
                        const blockId = cellValue & 0x3FF;
                        if (blockId === 0) continue;

                        const texIndex = textureSlots.get(blockId);
                        const slot = Number.isInteger(texIndex) ? texIndex : blockId % 256;
                        const u0 = (slot % 16) / 16 + uvInset;
                        const v0 = 1 - Math.floor(slot / 16) / 16 - uvInset;
                        const u1 = (slot % 16 + 1) / 16 - uvInset;
                        const v1 = 1 - (Math.floor(slot / 16) + 1) / 16 + uvInset;

                        const wx = wxBase + x;
                        const wz = wzBase + z;

                        for (const f of faces) {
                            const nx = x + f.dir[0];
                            const ny = y + f.dir[1];
                            const nz = z + f.dir[2];

                            let neighborId = 0;
                            if (nx >= 0 && nx < 16 && nz >= 0 && nz < 16 && ny >= 0 && ny < height) {
                                neighborId = blocks[ny + nx * height + nz * height * 16] & 0x3FF;
                            }
                            if (neighborId !== 0 && neighborId !== 18) continue;

                            for (const [vx, vy, vz] of f.verts) {
                                lines.push(`v ${wx + vx} ${y + vy} ${wz + vz}`);
                            }
                            lines.push(`vt ${u0} ${v1}`, `vt ${u1} ${v1}`, `vt ${u1} ${v0}`, `vt ${u0} ${v0}`);
                            lines.push(`f ${vOffset}/${vOffset} ${vOffset + 1}/${vOffset + 1} ${vOffset + 2}/${vOffset + 2}`);
                            lines.push(`f ${vOffset}/${vOffset} ${vOffset + 2}/${vOffset + 2} ${vOffset + 3}/${vOffset + 3}`);
                            vOffset += 4;
                        }
                    }
                }
            }
        }
        return lines.join('\n');
    }
});
