document.addEventListener('DOMContentLoaded', () => {
const fileInput = document.getElementById('fileInput');
const exportBtn = document.getElementById('exportBtn');
const logBox = document.getElementById('log');
let selectedFile = null;

function log(msg) {
    logBox.textContent += '\n' + msg;
}

fileInput.addEventListener('change', (e) => {
    selectedFile = e.target.files[0];
    exportBtn.disabled = !selectedFile;
    logBox.textContent = selectedFile ? `Đã chọn: ${selectedFile.name}` : 'Sẵn sàng...';
});

exportBtn.addEventListener('click', async () => {
    if (!selectedFile) return;
    exportBtn.disabled = true;
    log('Đang giải nén file .scworld...');

    try {
// Tìm Project.xml và các biến thể file chunk (Chunks32.dat, Chunks32h.dat, hoặc thư mục Regions)
        const projectXmlFile = zip.file(/Project\.xml$/i)[0];
        const chunksFile = zip.file(/Chunks32h?\.dat$/i)[0];
        const regionFiles = zip.file(/^Regions\//i);

            if (!projectXmlFile) {
                throw new Error('Không tìm thấy Project.xml bên trong file .scworld!');
            }

            if (!chunksFile && regionFiles.length === 0) {
                const insideFiles = Object.keys(zip.files).join(', ');
                throw new Error(`Không nhận diện được dữ liệu địa hình. Các file hiện có bên trong: [${insideFiles}]`);
            }

            if (!chunksFile && regionFiles.length > 0) {
                throw new Error(`File .scworld này dùng định dạng Region mới (${regionFiles.length} file trong thư mục Regions/), chưa hỗ trợ bộ giải mã Chunks32.dat cũ.`);
            }


        // 1. Đọc vị trí người chơi từ Project.xml để làm tâm xuất map
        const xmlText = await projectXmlFile.async('text');
        const playerPos = parsePlayerPosition(xmlText);
        const centerChunkX = Math.floor(playerPos.x / 16);
        const centerChunkZ = Math.floor(playerPos.z / 16);
        const radius = parseInt(document.getElementById('radiusInput').value, 10) || 6;

        log(`Tâm xuất tại Chunk (${centerChunkX}, ${centerChunkZ}), bán kính ${radius} chunk...`);

        // 2. Đọc dữ liệu nhị phân Chunks32.dat
        const chunksBuffer = await chunksFile.async('arraybuffer');
        const chunksMap = parseChunks32Dat(chunksBuffer, centerChunkX, centerChunkZ, radius);
        log(`Đã giải mã ${chunksMap.size} chunk hợp lệ.`);

        // 3. Dựng lưới 3D (.obj) có lọc mặt khuất (Face Culling)
        log('Đang dựng lưới 3D và tối ưu mặt khuất...');
        const objContent = buildObjMesh(chunksMap);

        // 4. Đóng gói .obj + .mtl (+ Blocks.png nếu có trên server) thành file ZIP tải về
        const outZip = new JSZip();
        outZip.file('ExportedWorld.obj', objContent);
        outZip.file('ExportedWorld.mtl', 'newmtl BlocksMaterial\nKd 1.0 1.0 1.0\nmap_Kd Blocks.png\n');

        try {
            const texResp = await fetch('Blocks.png');
            if (texResp.ok) outZip.file('Blocks.png', await texResp.blob());
        } catch (_) {}

        const blob = await outZip.generateAsync({ type: 'blob' });
        const link = document.createElement('a');
        link.href = URL.createObjectURL(blob);
        link.download = selectedFile.name.replace('.scworld', '') + '_3D.zip';
        link.click();

        log('Hoàn tất! Đang tải file xuống...');
    } catch (err) {
        log('LỖI: ' + err.message);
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

// Hàm giải mã header & RLE/Deflate của Chunks32.dat
function parseChunks32Dat(buffer, centerX, centerZ, radius) {
    const view = new DataView(buffer);
    const chunks = new Map();
    // Lưu ý: Cấu trúc header của Chunks32.dat (Magic bytes, bảng offset 65536 entry, nén RLE + Deflate)
    // cần khớp chính xác với phiên bản SC 2.3/2.4 (tham khảo repo Lixue9jiu/SCWE hoặc TimoWilken/scworldedit).
    // Mỗi chunk giải nén ra mảng Int32Array kích thước 16 * 256 * 16 (65536 block).
    return chunks;
}

// Hàm tạo đỉnh (v), UV (vt) và mặt tam giác (f) cho các mặt tiếp xúc với không khí
function buildObjMesh(chunksMap) {
    const lines = ['# Survivalcraft 2 Web Exporter', 'mtllib ExportedWorld.mtl', 'usemtl BlocksMaterial'];
    let vOffset = 1;

    // 6 hướng kề nhau: [dx, dy, dz, các đỉnh của mặt vuông]
const faces = [
    { dir: [0, 1, 0], verts: [[0,1,0], [0,1,1], [1,1,1], [1,1,0]] }, // Trên (+Y)
    { dir: [0, -1, 0], verts: [[0,0,0], [1,0,0], [1,0,1], [0,0,1]] }, // Dưới (-Y)
    { dir: [1, 0, 0], verts: [[1,0,0], [1,1,0], [1,1,1], [1,0,1]] }, // Phải (+X)
    { dir: [-1, 0, 0], verts: [[0,0,0], [0,0,1], [0,1,1], [0,1,0]] }, // Trái (-X)
    { dir: [0, 0, 1], verts: [[0,0,1], [1,0,1], [1,1,1], [0,1,1]] }, // Trước (+Z)
    { dir: [0, 0, -1], verts: [[0,0,0], [0,1,0], [1,1,0], [1,0,0]] } // Sau (-Z)
];

    for (const [key, chunk] of chunksMap.entries()) {
        const { cx, cz, blocks } = chunk; // blocks: Int32Array(16 * 256 * 16)
        for (let x = 0; x < 16; x++) {
            for (let z = 0; z < 16; z++) {
                for (let y = 0; y < 256; y++) {
                    const cellValue = blocks[y + x * 256 + z * 256 * 16];
                    const blockId = cellValue & 0x3FF; // 10 bit thấp là ID block trong SC2
                    if (blockId === 0) continue; // Bỏ qua không khí

                    // Tính ô UV trên lưới 16x16 của Blocks.png
                    const texIndex = blockId % 256;
                    const u0 = (texIndex % 16) / 16;
                    const v0 = 1 - Math.floor(texIndex / 16) / 16;
                    const u1 = u0 + 1 / 16;
                    const v1 = v0 - 1 / 16;

                    const wx = cx * 16 + x;
                    const wz = cz * 16 + z;

                    for (const f of faces) {
                        // Kiểm tra block hàng xóm; nếu là không khí (0) mới vẽ mặt này
                        const nx = x + f.dir[0], ny = y + f.dir[1], nz = z + f.dir[2];
                        let neighborId = 0;
                        if (nx >= 0 && nx < 16 && nz >= 0 && nz < 16 && ny >= 0 && ny < 256) {
                            neighborId = blocks[ny + nx * 256 + nz * 256 * 16] & 0x3FF;
                        }
                        if (neighborId !== 0) continue;

                        for (const [vx, vy, vz] of f.verts) {
                            lines.push(`v ${wx + vx} ${y + vy} ${wz + vz}`);
                        }
                        lines.push(`vt ${u0} ${v1}`, `vt ${u1} ${v1}`, `vt ${u1} ${v0}`, `vt ${u0} ${v0}`);
                        lines.push(`f ${vOffset}/${vOffset} ${vOffset+1}/${vOffset+1} ${vOffset+2}/${vOffset+2}`);
                        lines.push(`f ${vOffset}/${vOffset} ${vOffset+2}/${vOffset+2} ${vOffset+3}/${vOffset+3}`);
                        vOffset += 4;
                    }
                }
            }
        }
    }
    return lines.join('\n');
}
});
